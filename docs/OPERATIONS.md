# Civitics Platform — Operations Guide

Daily operations reference for running, developing, and deploying the Civitics platform.
Last updated: 2026-04-22.

> **Note (2026-04-22):** Supabase Pro cutover complete. Production is now on the `main` branch and the `shadow` schema has been promoted to `public` (migrations `20260422000000` + `20260422000001`). 11 RPCs were dropped during promotion — see `docs/FIXES.md` §POST-CUTOVER for the reimplementation backlog (FIX-097 through FIX-104).

---

## Environment Setup

### Two Environments

| | LOCAL (dev) | PROD |
|---|---|---|
| App | `pnpm dev` on `localhost:3000` | `https://civitics-civitics.vercel.app` (auto-deploy from `main`) |
| Database | Local Supabase (`supabase start`) | Supabase **Pro** project `xsazcoxinpgttgquwvuf` |
| Studio | `http://127.0.0.1:54323` | `supabase.com/dashboard/project/xsazcoxinpgttgquwvuf` |
| DB URL | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` | From Supabase dashboard → Project Settings → Database |
| API | `http://127.0.0.1:54321` | `https://xsazcoxinpgttgquwvuf.supabase.co` |
| Vercel plan | n/a | **Pro** since the April cutover — sub-daily crons allowed (five live, down to `*/2`) |

### Required Tools

| Tool | Minimum Version | Install |
|------|----------------|---------|
| Node.js | 20.0.0 | nvm-windows: `nvm install 20` |
| pnpm | 9.0.0 | `npm install -g pnpm@9` |
| Docker Desktop | Latest | Required by Supabase CLI for local DB |
| Supabase CLI | Latest | `pnpm dlx supabase` or `npm install -g supabase` |
| psql | Any | Bundled with PostgreSQL install |
| ngrok | Latest | `ngrok.com/download` |

**Package manager: pnpm only. Never npm or yarn.**

### Environment Files

The monorepo uses a single `.env.local` at the **repo root** (`c:\Users\Craig\Documents\Civitics\App\.env.local`). `next.config.mjs` loads this file manually before Next.js initializes, so it covers both dev and build.

```
.env.local          ← ACTIVE file, gitignored, never committed
.env.local.dev      ← Saved config pointing at local Supabase (copy to .env.local to use)
.env.local.prod     ← Saved config pointing at production Supabase (copy to .env.local to use)
.env.example        ← Key names only, no values, committed to git
```

**Switching environments:**

```powershell
# Switch to local Supabase
Copy-Item .env.local.dev .env.local

# Switch to production Supabase
Copy-Item .env.local.prod .env.local
```

**What goes in each file:**

`.env.local.dev` (local Supabase):
```
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_xxx   # from: supabase status
SUPABASE_SECRET_KEY=sb_secret_xxx                         # from: supabase status
CIVITICS_ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_ADMIN_API_KEY=...
ANTHROPIC_ORG_ID=...
NEXT_PUBLIC_MAPBOX_TOKEN=pk...
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_R2_ACCESS_KEY_ID=...
CLOUDFLARE_R2_SECRET_ACCESS_KEY=...
CLOUDFLARE_R2_BUCKET_DOCUMENTS=civitics-documents
CLOUDFLARE_R2_BUCKET_CACHE=civitics-cache
CLOUDFLARE_R2_PUBLIC_URL_DOCUMENTS=...
CONGRESS_API_KEY=...
REGULATIONS_API_KEY=...
FEC_API_KEY=...
CRON_SECRET=...
ADMIN_EMAIL=...
STORAGE_PROVIDER=r2
```

`.env.local.prod` (production Supabase):
```
NEXT_PUBLIC_SUPABASE_URL=https://xsazcoxinpgttgquwvuf.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_xxx   # from Supabase dashboard
SUPABASE_SECRET_KEY=sb_secret_xxx                         # from Supabase dashboard
# ... same other keys as above
```

**When adding a new API key:**
1. Add value to `.env.local`
2. Add to Vercel immediately: Settings → Environment Variables
3. Add key name only (no value) to `.env.example`
4. Update `CLAUDE.md` if architecturally relevant

**The local clone's migration history (FIX-1351, cc-249).** `node scripts/db-query.mjs --local --file <migration>` applies a file but records no version, so the clone's `supabase_migrations.schema_migrations` drifted 16 files behind its live state and `migration up --local` died re-applying them. Rehearse each new migration ×2 with `db-query --local --file` (rule 241's idempotency check), THEN record it with `supabase --workdir <worktree> migration up --local` — the third, recording apply of an idempotent file. Never `supabase db reset` to fix a drifted history: insert the missing `(version, name)` rows instead.

---

## Daily Dev Workflow

### Morning Startup

```powershell
# 1. Start Docker Desktop first (required by Supabase CLI)
# Wait for Docker to finish starting

# 2. Start local Supabase
cd C:\Users\Craig\Documents\Civitics\App
supabase start

# 3. Verify local Supabase is running
supabase status
# Shows API URL, DB URL, Studio URL, and keys

# 4. Switch to local env (if not already)
Copy-Item .env.local.dev .env.local

# 5. Start Next.js dev server
pnpm dev
# App available at http://localhost:3000
# Turbo runs all packages in watch mode
```

**Verify local Studio is accessible:** Open `http://127.0.0.1:54323` — you should see the Supabase dashboard for the local database.

### Verify Local App Is Working

```powershell
# Test the status API — should return JSON with 6 self-test results
(Invoke-WebRequest "http://localhost:3000/api/claude/status" -UseBasicParsing).Content
```

All 6 checks should pass. `nightly_ran_today` will fail if cron is disabled — expected during local dev.

### ngrok for Remote Verification

When you need to test from mobile or share with someone else:

```powershell
# Start ngrok with the skip-browser-warning header (required for local tunnel)
ngrok http 3000 --request-header-add "ngrok-skip-browser-warning: true"
```

Or use an ngrok policy file (`ngrok-policy.yml` in repo root) to set the header automatically:
```powershell
ngrok http 3000 --traffic-policy-file ngrok-policy.yml
```

### Evening Shutdown

```powershell
# Stop local Supabase (prevents unnecessary Docker resource usage overnight)
supabase stop

# Or stop and keep data:
supabase stop --no-backup
```

---

## Git + Deployment Workflow

### Branch Strategy

```
main            → production (civitics-civitics.vercel.app) — auto-deploys to Vercel on every push
feature/*       → local only, never pushed directly (merge to main when ready)
```

*(Pre-cutover the production branch was `master`; that was renamed to `main` on 2026-04-22 and `qwen/phase1` was deleted. Local + remote converged to a single `main`.)*

### Commit Conventions

```
[skip vercel] type(scope): description    ← local dev commit, no Vercel deploy
type(scope): description                  ← triggers Vercel build + deploy
```

**What actually skips (FIX-1359).** Vercel has no commit-message skip of its
own, so until 2026-10-28 the tag did nothing and every push built production.
`apps/civitics/vercel.json` now carries `"ignoreCommand": "bash
scripts/vercel-ignore-build.sh"`, which Vercel runs in the project's root
directory before each git deployment (exit 0 = skip, 1 = build). It
**overrides** the dashboard's Ignored Build Step, which had skipped every
Preview and no Production build, so the script restates that first: anything
but `VERCEL_ENV=production` skips (feature-branch pushes never build). For
Production it compares `VERCEL_GIT_PREVIOUS_SHA` (the last deployment that
SUCCEEDED) with `HEAD`, because Vercel builds only a push's tip:
- **skip** when every commit in that range is `[skip vercel]`-headed, or when
  nothing under `apps/civitics`, `packages/` or the root `package.json` /
  `pnpm-lock.yaml` / `pnpm-workspace.yaml` / `turbo.json` / `.npmrc` changed
  (docs, receipts, the bots, `supabase/`, `scripts/`);
- **build** otherwise, and on any doubt (no previous sha, one the shallow clone
  cannot reach, a redeploy).
So the tag is per RANGE: one untagged commit in a push builds everything
undeployed under it. A commit is tagged only when `[skip vercel]` heads its
subject (FIX-1364): a record whose subject quotes a skip line mid-subject is
untagged. Tagged app changes ship with the next untagged push — at
the latest the 00:09Z receipts bot. A skipped deployment reads **Canceled** in
the Vercel list.

**Types:** `feat`, `fix`, `perf`, `chore`, `docs`, `refactor`

**When to use `[skip vercel]`:**
- All local dev and WIP commits
- Documentation-only changes
- Config changes not yet ready for production
- Any commit you're not confident has a passing build

**When to deploy (push without `[skip vercel]`):**
- You've run `pnpm build` locally and it passes clean
- You've batched multiple improvements into a coherent release
- You've tested locally against production data (`.env.local.prod`)
- One deploy per "release" — don't push 10 small commits; batch them

### Deploy Sequence

```powershell
# 1. Test locally
pnpm build          # MUST pass clean — Vercel uses strict TypeScript
pnpm dev            # Smoke test at localhost:3000

# 2. Commit without [skip vercel] tag, on the FIX's worktree branch (never on the
#    primary checkout — root CLAUDE.md §Deployment; `pnpm session:worktree <id>`)
git add packages/... apps/...
git commit -m "feat(scope): description"

# 3. Land by fast-forward from the rebased branch — Vercel builds on the push
git fetch origin && git rebase origin/main
git push origin feature/fix-<id>:main     # rejected if main moved: rebase, retry

# 4. Monitor build
# Vercel dashboard: vercel.com/civitics-platform/civitics

# 5. Verify on production
# https://civitics-civitics.vercel.app
# (Invoke-WebRequest "https://civitics-civitics.vercel.app/api/claude/status" -UseBasicParsing).Content

# 6. Resume local dev commits with [skip vercel]
git commit -m "[skip vercel] chore: next change"
```

### A workflow file that does not parse (FIX-1414)

GitHub does not run a `.github/workflows/*.yml` it cannot parse. What it does instead:

- **Every push to `main` makes a failed run of that workflow, at 0 s**, whatever the push
  changed and whether or not the file has a `push:` trigger (`irs990.yml` has none).
  Docs-only and `[skip vercel]` pushes count too: GitHub cannot read the file's `on:`,
  so it cannot tell that the push is not one of its events.
- **What it looks like:** `gh run list --workflow <file>` shows `failure … push … 0s`.
  `gh run view <id>` prints `This run likely failed because of a workflow file issue.`
  and nothing more. `pnpm check:workflows <file>` gives the line and column.
- **Its `on.schedule` never fires.** The schedule lives inside the file. `irs990.yml`
  did not parse from `fa3a54cd` (cc-278, 2026-11-14 ~04:53Z) to `c63d2784` (cc-282,
  2026-11-15 05:15Z). That was 19 zero-second push failures. Had it gone on to Mon 11-16,
  the 15:00Z slot would not have run.
- **The usual cause** is a plain-scalar `run:` whose text holds a `: ` (colon-space) or
  starts with a YAML indicator (`*`, `&`, `!`, `{`, `[`, `#`). In irs990.yml it was
  `echo "unzip: no Deflate64 line …"` at 100:57. Put such a command in a `|` block
  scalar.

**The guard:** `pnpm check:workflows` (`scripts/check-workflows-parse.mjs`) parses every
workflow file with js-yaml. It fails on the first one that does not parse, printing
`file:line:col`, and on one with no top-level `jobs` key. It takes file paths to check
just those. `tests.yml` runs it as a blocking step after the install. Its `paths-ignore`
is `docs/**` only, so a workflow-only push is gated. It is **not** in the pre-push hook:
a worktree that has not re-installed has no js-yaml. Run it before pushing any
`.github/workflows/**` change. `pnpm check:workflows:test` is its fixture suite. Its
kill proof reads `fa3a54cd` from history, so it needs a full clone. It parses only, so
expressions, action inputs and cron strings are not linted.

### FIXES workflow — mechanics

The rules are in root `CLAUDE.md` §FIXES Workflow, the trailer vocabulary in
`docs/cc/PROMPT_TEMPLATE.md` §FIX bookkeeping; this is the how. The FIX-1016
history is in `docs/archive/claude-md-root-2026-10-23.md`.

| command | does |
|---|---|
| `pnpm fixes:status [FIX-NNN …] [--open\|--closed] [--since D] [--json]` | the derived status, e.g. `FIX-914 closed 2026-09-09 42b36de3 prod-only …` |
| `pnpm fix:add --title "…" --severity "🟠" --size S --section "…" --lane ops --body "…"` | appends a bullet with the next free id and its `<!--lane:…-->` marker; prints the id. The id is one above every one in use (below) |
| `pnpm fix:reopen FIX-NNN --note "…"` | appends a `reopen` row; refuses an id with no bullet marker, or one already OPEN |
| `pnpm fixes:sync` (`fixes:sync:dry`) | scans trunk-ancestor trailers and appends `(id, sha, verified)` rows to `done.log`, dated by the committer instant in UTC (FIX-1319); never touches FIXES.md |
| `pnpm fixes:check` | exits 1 on drift, an off-trunk completion, or a checkbox that contradicts the log |
| `pnpm fixes:test` | the parser, derivation, trunk-guard, `fixes:clean` and `session:check` suites — run after touching `scripts/fixes-sync.mjs` |
| `pnpm fixes:clean [--older-than N]` / `fixes:archive` / `fixes:housekeep` | the only in-place FIXES.md edits: run **deliberately** — by hand or the weekly bot, never by a session's sync — behind the trunk guard |

**What `fix:add` reads for the next id** (FIX-771, FIX-1506): the id markers
in this tree's `FIXES.md`, `origin/main:docs/FIXES.md` (after a quiet
`git fetch`), every local branch's committed `FIXES.md` (one
`git cat-file --batch`), and every other worktree's working copy from disk;
any `FIX-NNN` in `done.log`; the archive's markers. The branches and
worktrees are what concurrent prompts have filed and not landed yet. A
source it cannot read is a `WARN` line, not an abort. When a branch or a
worktree holds an id above this tree's and `origin/main`'s, one line names
it. On the primary the read takes about 80 ms over 9 copies (cc-404).

**The weekly bot** (FIX-1345): `.github/workflows/fixes-housekeep.yml`, Mondays 10:00Z, runs `fixes:clean --older-than 7` → `fixes:archive` → `fixes:check:trunk` (the hook's checker) + `fixes:test` and commits the move as `github-actions[bot]`; a red check pushes nothing.
The 7-day grace keeps a bullet closed this week in its live section, where this week's worktrees append, so the move never conflicts with one; `fixes:status` still sees an archived id.
Run `pnpm fixes:clean` / `fixes:archive` by hand only when you want it sooner, and commit immediately.

**`pnpm check:job-registry`** (FIX-1307, tests.yml) has two modes. By default (FIX-1325) it also compares the seed fences with the live `job_registry` in the newest `docs/receipts/<day>.json` that carries one: `RETURNED:` and `UPDATED: … (<migration>)` lines are informational, and a live value no migration UPDATEs is red. `--fences-only` is the pre-FIX-1325 check: fences against the receipts' `cron_jobs[]` and the scheduled workflows.

**Status:** OPEN if an id has no `done.log` row, or its LAST row has `reopen` in
the sha column; CLOSED otherwise. It keys on column 3 and row order only, never
column 4 (`verified`), which is informational. One implementation:
`scripts/lib/fix-status.mjs`.

**`Verified:` values**, as normalized in `done.log`: `local` → `local-only`
(exercised against local Docker only); `prod` → `prod-only` (a runtime action run
only on prod — pair it with a local follow-up); `local + prod` → `local+prod`
(a local smoke test AND a post-deploy prod check, or a runtime action re-run on
each DB). No trailer → `unverified`. A `Closes:` commit takes
`closes-as-recognized` (the default), `-superseded`, `-redirected` or `-no-op`.
On a mixed commit, `Verified[FIX-NNN]: …` overrides the global value for that id
(FIX-369). An id under both `Fixes:` and `Closes:` in one commit: `Fixes:` wins.

**Audit greps** on `docs/done.log`: `"| prod-only |"` (no local repro),
`"| local-only |"` (prod side never confirmed), `"| unverified |"` (trailer
forgotten), `"| closes-as-"` (administrative closures). Rows before 2026-05-18
used `Fixes:` for both kinds, plus a few one-off `superseded` / `redirected` values.

---

## The CC runner

`pnpm cc:runner` starts the `/cc` runs that need nobody at the keyboard, one background
session each, and the review of what they landed. It shows where every prompt stands. Run it
from the primary checkout.

**Nothing starts until both parts of "Going live" below are done.** Without them `watch` only
says what it would do, and `launch` refuses.

### Watching

```powershell
pnpm cc:runner watch --dry-run          # says what it would start; starts nothing
pnpm cc:runner watch                    # the same, until it is live
pnpm cc:runner watch --dry-run --once   # one look, then exits; fine beside a running watch
pnpm cc:runner status                   # every prompt's state, the counts, and the reviews that are due
pnpm cc:runner status --all             # the landed ones too; without --all they are only counted
```

`watch` looks once a minute and prints a line only when something changes. Leave it open in
its own terminal. **Ctrl+C stops it.** Nothing new starts then, and runs in flight go on. In the
middle of a landing it stops when the landing is done.
Only one `watch` runs at a time; a second one names the first one's process and exits.

### When `watch` restarts itself

`watch` is two processes in one window: the real one, and a small loop around it. Once a minute
the real one compares its own files with what they were when it started. When one differs, mostly
because a landing has just pulled the primary checkout, it says so and the loop starts it again
on the new code:

```
01-01 18:24Z  the runner's code changed on disk (scripts/lib/cc-queue.mjs): restarting
```

Sessions that wait go on waiting from the same time. `--once` never restarts.

- **Restart it by hand when the line names `scripts/lib/cc-restart.mjs`:** the loop is in that
  file, and it keeps the code it was started with. Press Ctrl+C, then start `watch` again.
- New code that fails to start ends `watch`, with the error in the window.

### Pausing, holding, stopping

```powershell
pnpm cc:runner pause                    # nothing new starts; runs in flight finish
pnpm cc:runner resume
pnpm cc:runner hold 523                 # skip this one prompt
pnpm cc:runner release 523
pnpm cc:runner stop 523 wrong branch    # stop its session; the words after the number are the reason
pnpm cc:runner launch 523               # start this one now, if its state is ready
pnpm cc:runner review ops               # start a review of what awaits one on that desk, due or not
```

`pause` holds reviews too. A review that is in flight goes on.

`stop` leaves the run's worktree and its `.running` file alone, so work that was not
committed is still there. `claude attach <session>` reopens the conversation. The runner
never starts a stopped prompt again: to let it, remove `cc-<n>.stopped`, and `cc-<n>.launch`
and `cc-<n>.running` if they are there.

### Starting one by hand

`/cc <n>` still runs any prompt by hand, at any time. **A prompt that builds or probes the
runner is always started by hand:** the guard denies its commands in a run the runner starts.
Put a `cc-<n>.hold` file beside such a prompt (`pnpm cc:runner hold <n>`), so that the runner
leaves it alone. `/cc` does not read that file.

### Tagging a FIX

A small open FIX can run from its own bullet, with no prompt written for it. Tag it from the
primary checkout, pulled:

```powershell
pnpm cc:stub fix FIX-1559 --desk ops    # --desk is optional: ops, app, or runner for the runner's own code
```

It writes `cc-prompt-<n>-fix1559-direct.md`, a stub, in the prompts folder and prints its path.
The stub is the tag: the runner starts it when its turn comes, and `/cc <n>` runs it by hand.
The run follows [DIRECT_FIX.md](cc/DIRECT_FIX.md).

**You judge whether the FIX is fit; nothing after you asks again.** Fit means code only, no
decision left in the bullet, nothing a visitor reads, and a result that tests can check. You
tag it, or a review does and tells you.

It refuses a FIX that:

- is closed, or has no bullet in `docs/FIXES.md`;
- has no lane;
- is not size S;
- is already named by a prompt's `fix:`, whether that one has run or not.

**To untag one,** hold it: `pnpm cc:runner hold <n>`, which writes `cc-<n>.hold`. No script
deletes a stub. `/cc <n>` does not read a hold, so do not start a held one by hand.

If the run's report says `needs a prompt`, the FIX stays open and wants a written one.

### What each state means

| State | Means |
|---|---|
| `waiting` | Its `when:` does not hold yet; the line says what it waits on |
| `held` | A rule keeps it back; the line says which |
| `ready` | It may start. The lowest number goes first |
| `starting` | Launched, and the run has not marked itself yet. After 10 minutes it is marked `never started`, unless its session is working: then the line says so, and after 30 minutes it is marked `never marked itself` |
| `running` | In flight, with hours and minutes. `long` means over 4 hours; it is left alone. If its session has ended with no report, the line says so, and after 30 minutes it is marked `ended without a report` |
| `landing` | The runner started it, its `.running` file was there and is gone, and no report is on `main` yet. Nothing else starts. After 15 minutes it is marked `its marker went and no report came` |
| `needs input` | Its session waits on a prompt. After 30 minutes the runner stops it |
| `stopped · not working` | Its session is idle and nobody is working in it. After 10 minutes with no report it is marked `ended without a report` |
| `stopped` | Stopped by you or by the runner; the line says why |
| `landed` | Its report is on `main`, and its number is under `minCc`, or none is set. No review is owed |
| `landed · verify FAILs` | From `minCc` up: its report is on `main`, and `cc:verify` finds a claim the tree contradicts |
| `awaiting review` | From `minCc` up: its report is on `main` and verifies, and no desk has read it |
| `yours` | Supervised. The runner never starts it, stops it or times it out |

The runner times out only sessions it started itself. While Claude Code's session list cannot be
read, it times nothing out and starts nothing. The waits go on, and `watch` says when it reads again.

### At a landing

A run the runner started is over when its report is on `origin/main` and its `.running` file is
gone. To see that, `watch` runs `git fetch origin main` in the primary checkout while such a run
is in flight, at most once a minute. Then it does these seven steps, in this order. Each has a
time limit, is done once, and is a line in the terminal and in `runner.log`, where `ms` is how
long it took. One that fails says so, and the next one still runs. What is ready starts at the
next tick.

| Step | Does | When it fails, its line reads |
|---|---|---|
| `pull` | `git pull --ff-only` in the primary checkout, by `session:check`'s rule: on `main`, clean, nothing local ahead | `primary NOT pulled: 1 uncommitted path(s)`, or the other reason. Pull it yourself: the next run starts from there |
| `verify` | `cc:verify`'s counts for the report, as it is on `main` | `failed — …`. CI counts as `unchecked` here; the `ci` step reads it |
| `open count` | How many FIXes are open, beside the count when the run started. It does not judge the difference | `failed — …`, or `not counted when it started` |
| `ci` | CI for the newest commit of the run that has a CI run, and which commit that is: `green`, `red <run id>` or `running` | `unreadable — …`: `gh` is signed out, or gave no answer |
| `sweep` | `pnpm session:worktree:sweep --apply`, which takes the run's worktree | `… LEFT: 1595`: that tree could not be removed, and the next sweep tries it. `failed — …`: the sweep refused or did not finish |
| `record` | Writes `cc-<n>.landed` | `failed — …`. It is not tried again until `watch` is restarted |
| `board` | `pnpm board` | `failed — …`. Run it yourself |

- `no run for any commit of this run` is normal when every commit touched only docs: `tests.yml` skips those.
- `cancelled <run id>` means a newer push replaced that CI run, so this commit was never tested alone.
- CI that is still `running` is read again at each tick, for the same commit, for half an hour. Then it is left as `unknown`.
  The board shows what it was at the last `pnpm board`.

`cc-<n>.landed` is what the review and the board read:

```json
{ "cc": 531, "landed_at": "…", "verify": { "pass": 13, "fail": 0, "unchecked": 1 }, "open_before": 46,
  "open_after": 45, "ci": "green", "ci_sha": "64f04076", "stopped_items": 0, "pulled": "primary: pulled 3 commit(s) → 1a2b3c4d",
  "swept": "removing: 1 · kept: 1 · orphan dirs: 7" }
```

A dry run prints each step as `would land cc-<n>: …` and does none of them, but it does fetch. A
run started by hand gets no landing: its own `/cc` does that work.

### A run the runner started ends at its marker

Such a run stops once it has removed its `.running` file. `pnpm cc:prompt <n> --done` tells it to:
`started by the runner: end here`. It renders no board and removes no worktree, because the landing
does both. A run started by hand still does both itself.

### When a review is due

The runner says which desk has reports to review, and starts the review itself for the desks in
`reviewDesks` (the next part). A desk that has only drained waits until two hours after its last
review began; the line then says so.

```
review due · ops: cc-540, cc-541 — the desk has drained
```

`watch` prints that line when a desk's list changes, `status` prints it under its table, and the
board's strip has it on top. A list is every report of that desk nobody has read. It is due when:

- the desk has **drained**: nothing of it is in flight, and the runner would start nothing more of
  it without you or a date;
- or one of its runs was stopped and left no report, or one of its reports has a verify FAIL;
- or its oldest report landed four hours ago or more.

| A prompt of that desk | Keeps it from draining |
|---|---|
| `ready`, `starting`, `running`, `landing`, `needs input`, `stopped · not working` | yes |
| `held` by what is in flight, by `maxParallel`, or by `session:held` | yes |
| `held` by a `.hold`, its own front matter, `minCc`, a pause, or a report with a FAIL | no: that waits for you |
| `waiting` on a prompt that is itself running or about to | yes |
| `waiting` on a date, on a prompt you have to start, or on one that was stopped | no |
| `yours` | only while it runs |
| `stopped`, and every state of a prompt that has landed | no |

Prompts with no `desk:` are a group of their own, `none`. A stop on a desk with no report waiting
makes no line: there is nothing to review yet.

A review writes `runner\review.claim` before it reads anything. For two hours the line then ends
`· a review began at 01-01 09:26Z`, and the runner starts no other review of those reports. A report
leaves the list when its `cc-<n>.reviewed` is there.

### Reviews the runner starts

A review is a background Claude Code session called `review-<desk>`. It checks the desk's reports,
writes the desk's handoff and its next prompts, and marks the reports. It reads the repo and writes
only in the prompts folder. What it reads and writes is [REVIEW.md](cc/REVIEW.md).

`watch` starts one when a desk has a review due and all of this holds. It starts none while dry.

- The desk is in `reviewDesks`: `ops` and `app`, if `config.json` does not say. Another desk's
  review is only said to be due: you start that one.
- No review is in flight, on any desk.
- The runner is not paused, and the day's limit is not reached.
- The runner has not started a review of these same reports before.
- If the desk has only drained: two hours have passed since its last review began, whoever started
  that one.

**The two hours** are there so that one review covers several runs (cc-551). The due line says when
the next one may start:

```
review due · app: cc-549 — the desk has drained · the last review of app began at 01-02 09:19Z: the next is not before 11:19Z, unless a run stops or fails verify
```

A run that was stopped with no report, a verify FAIL, and a report that has waited four hours do not
wait for it. Nor does another desk.

- **To have one sooner:** `pnpm cc:runner review app`. That start is never held, and counts as the
  desk's last.
- **To change it:** `minReviewGapMinutes` in `config.json`, a whole number of minutes. It is 120 when
  the key is not there, and `0` turns it off.

A review takes no run's place and holds no run back, with one exception: a prompt written while it
is in flight waits until it is over.

**What you see,** in `watch`:

```
01-02 04:10Z  review due · ops: cc-540, cc-541 — the desk has drained
01-02 04:10Z  review of ops started: session 1a2b3c4d · cc-540, cc-541
01-02 04:31Z  review of ops is over: cc-540, cc-541 · 2 for Craig · desk/handoffs/ops/handoff-2027-01-02-….md
```

`2 for Craig` counts what waits for you: the items you have to rule on, and the prompts only you can
start. `status` shows the review in flight. The board's strip shows it too, with each desk's last one.

**How you rule.** The session stays open with that list as its last message. Open it and answer:

```powershell
claude attach 1a2b3c4d
```

It writes your words into the handoff and changes the prompts of its own that have not started. Or
tell a Cowork desk.

**When one goes wrong:**

| What happened | What the runner does |
|---|---|
| Its session stopped working and a report is not marked | After 10 minutes it says `ended without marking cc-541`, once. It does not start that review again. The due line then ends `· the last review ended without marking cc-541` |
| Its session waits on a prompt | After 30 minutes it stops the session, and says the same |
| It has worked for over two hours | The line says `long`. Nothing is stopped |
| It did not start | It says why. After 10 minutes it counts as ended, as in the first row |

A new report on that desk makes a new batch, and the runner reviews that one. To have the old one
reviewed now: `pnpm cc:runner review ops`. It works for any desk, and for `none`, the prompts with no
`desk:`. It refuses while the runner is dry or paused, or while another review is in flight. If it
says a review began and you know that one is dead, remove the file it names.

**You can also start one without the runner:** `/cc-review ops` in Claude Code, or Run now on the
Cowork task "Civitics review desk". The guard is not there for either.

If the review's guard turns out to have a hole, set `REVIEW_BOUNDARY_CLOSED` in
`scripts/lib/cc-reviews.mjs` to `false` on `main`. Reviews are then only said to be due.

### The limits of a day

The runner starts at most 12 runs and 6 reviews a day, by this computer's clock. At a limit it says
so once, and starts no more of that kind until midnight:

```
01-02 23:40Z  12 runs started today, and maxStartsPerDay is 12: none until 01-03 08:00Z
```

What would have started reads `held` with that line. `launch <n>` and `review <desk>` still work, and
are counted. Starts are counted from `runner.log`, so restarting `watch` changes nothing. To change
the limits, the desks or the gap between two reviews, add them to `config.json`; a running `watch`
takes them within a minute:

```powershell
Set-Content ..\Claude\civitics\runner\config.json '{ "maxParallel": 1, "minCc": 531, "reviewDesks": ["ops", "app"], "maxStartsPerDay": 12, "maxReviewsPerDay": 6, "minReviewGapMinutes": 120 }'
```

**On the board,** the strip "CC runner" shows what the last tick saw: what is in flight, ready,
held, landed and stopped, the supervised prompts that wait for you, the reviews, and a day's limit
that is reached. It is drawn when
`pnpm board` runs. `not watching since <time>` means no `watch` had looked for five minutes.

### What holds a prompt back

- It is not `unattended-ok`, or its posture is not `code-only` or `prod-reads`, or its front matter has a problem.
- Its text still holds `{{now}}`: whoever writes it has not finished. `pnpm cc:prompt --stamp <n>` puts the time there.
- It is a plan-step stub (`kind: step`), which is not built yet.
- Something is in flight, whoever started it, and neither prompt names the other in `concurrent_with`.
- `maxParallel` runs that the runner started are in flight.
- A prompt it waits on landed with a verify FAIL.
- Its number is under `minCc`.
- The day's limit of runs is reached.
- It was written while a review is in flight, and that one is not over.
- For `prod-reads`: another `prod-reads` run or a supervised `prod-writes` run is in flight, or
  `session:held` does not say prod is free. That is the runner's only read of prod.
  `status` never makes it, so it shows such a prompt as `held`.

### Going live

1. The config says which number to start from. Prompts below it never start, and no review is
   owed for them:

   ```powershell
   Set-Content ..\Claude\civitics\runner\config.json '{ "maxParallel": 1, "minCc": 531 }'
   ```

2. The switch is on:

   ```powershell
   New-Item ..\Claude\civitics\runner\runner.live
   ```

A running `watch` picks up either change within a minute. **To go back to dry:**
`Remove-Item ..\Claude\civitics\runner\runner.live`. If the unattended boundary turns out to
have a hole, set `BOUNDARY_CLOSED` in `scripts/lib/cc-queue.mjs` to `false` on `main`: nothing
starts then, whatever these two files say.

### What a run it starts cannot do

A guard reads every command first, a subagent's too, and a guard that fails blocks the
command. The list is in [PROMPT_TEMPLATE.md](cc/PROMPT_TEMPLATE.md), section 10. A run cannot
start or steer another session: of `claude` it may run only the version and the help, and of
`cc:runner` only `status` and `sessions`. Nor can it tag a FIX with `cc:stub`. Each denial is a
line in `guard.log`.

A review has the same guard in a mode of its own. It may use `cc:stub`. It may not read prod at all,
start any workflow, run a git command that is not on a list of reads, or write a file outside its
places in the prompts folder and the temp folder:

```powershell
Get-Content ..\Claude\civitics\runner\guard.log -Tail 20
```

### The files

All are in `..\Claude\civitics`, outside the repo.

| File | Written by | Is |
|---|---|---|
| `cc-<n>.launch` | the runner | It started this one: when, with which session and Claude Code version, how many FIXes were open, and when it first saw the `.running` file |
| `cc-<n>.running` | `/cc` | The run is in flight |
| `cc-<n>.hold` | `hold` | Skip this one |
| `cc-<n>.stopped` | `stop`, or the runner | Stopped, and why |
| `cc-<n>.landed` | the runner | What the seven steps of a landing gave |
| `cc-<n>.claim` | `cc:prompt --claim`, `cc:stub` | This number is taken for a prompt that is being written. `cc:stub` removes its own; the other kind stays. One left by a crash only costs the number |
| `cc-<n>.reviewed` | the review | A desk has read the report; the prompt leaves the table |
| `runner\runner.paused` | `pause` | Nothing new starts |
| `runner\runner.live` | you | The switch |
| `runner\config.json` | you | `maxParallel` (2 if not set), `minCc`, and for reviews and limits `reviewDesks`, `maxStartsPerDay`, `maxReviewsPerDay`, `minReviewGapMinutes` (120 if not set; 0 is off) |
| `runner\review.claim` | the review | It has begun: when, and which reports it reads. The runner only reads it |
| `runner\review.launch` | the runner | The last review it started: the desk, the reports, the session, when |
| `desk\handoffs\<desk>\`, `desk\lessons.md` | the review | The desk's handoffs, and lessons for whoever writes prompts |
| `runner\runner.log` | the runner | One JSON line for each start, stop, change of state, landing step, review that comes due, starts or ends, limit, restart and dry-run "would". The day's limits are counted from it |
| `runner\status.json` | `watch`, every tick, and `status` | What was seen: dry or live, paused, the limits, each listed prompt's state, in `review` which desks have reports to review and which of those are due, and in `reviews` the one in flight, each desk's last one and the day's counts. The board's strip and a review read it |
| `runner\guard.log` | the guard | One JSON line for each denial in an unattended run or a review: when, which session (and subagent), the tool, the rule, the start of the command or the file |
| `runner\watch.lock` | `watch` | Which process is watching. One left by a closed terminal is taken over |
| `runner\verify.json` | the runner | Kept `cc:verify` results; safe to remove |
| `runner\seen.json` | `watch`, when it changes | Since when each session has waited on a prompt, sat idle, been done with no report, or been landing. A `watch` started later goes on from these times, so time while none ran counts. Without the file they start from 0:00 |
| `runner\profile.json`, `profile-review.json` | the runner | The unattended profile and the review's, rebuilt at every start |

A run counts as landed when its report is on `origin/main` as this clone last had it. The
runner's only git writes are in the primary checkout: that fetch, the pull and the sweep. The
rules are in `scripts/lib/cc-queue.mjs` and `scripts/lib/cc-landing.mjs`, and
`pnpm cc:runner:test` covers them. The plan is [cc-runner.md](cc/projects/cc-runner.md).

---

## Database Operations

### Local Supabase

```
Connection string:  postgresql://postgres:postgres@127.0.0.1:54322/postgres
Studio UI:          http://127.0.0.1:54323
API endpoint:       http://127.0.0.1:54321
Keys:               run `supabase status` to get local publishable/secret keys
```

### Schema Changes — Always Via Migrations

**Never modify the database schema directly. Always use migration files.**

```powershell
# 1. Make schema change locally (e.g., in Supabase Studio or via SQL)

# 2. Generate migration file from the diff
supabase db diff --local -f migration_name
# Creates: supabase/migrations/YYYYMMDDHHMMSS_migration_name.sql

# 3. Rehearse it twice on the clone, then record it (FIX-1351; never `supabase db reset` —
#    the clone cannot replay from zero, see §Environment Files)
node scripts/db-query.mjs --local --file supabase/migrations/<file>.sql   # x2: the second run must change nothing
supabase --workdir <worktree> migration up --local                       # the third, recording apply

# 4. Push migration to production — the gated, dry-run-first path (root CLAUDE.md §Database)
pnpm db:push:prod -- --dry-run
pnpm db:push:prod
```

**Migration rules:**
- Append-only — never modify an existing migration file
- Always reversible — include a `-- DOWN:` section or document manual rollback
- Filename format: `YYYYMMDDHHMMSS_description.sql` — the 14-digit timestamp the CLI orders by; this repo names the FIX (`20261026000000_fix1349_move_ec_fe_vacuums.sql`)
- Never `DROP TABLE`, `TRUNCATE`, or `DELETE` without explicit confirmation

**A held migration on main rides every later push (rule 411, cc-259).**
`supabase db push` has no exclude flag. `--include-all` only widens the set,
and `scripts/db-push-prod.mjs --workdir` applies EVERY pending file in the
folder. So once a file is on `main` but its push is held, either it holds
every push behind it, or the next push carries it deliberately. In that case
the push's dry run lists it, and its STOP table names what it fires on
landing. The worked case: `20261102000000_fix1374_…` was held on 11-02 (the
box was IO-throttled). Its five sweeps are `by … 1 * *` with the 1st already
past, so they would RETURN and arm the moment it landed. cc-259's six files
therefore landed on `main` with no push, and cc-263 (Sat 11-07) pushes all
seven in one gated class-P push.

### Current Migration State

All migrations live in `supabase/migrations/`. As of 2026-04-22 the chain spans three eras:

1. `0001`–`0024` — legacy public-schema era (pre-shadow).
2. `20260417*`–`20260421000007` — Stage 1 shadow schema build-out (17 tables in `shadow.*`).
3. `20260422000000` — **promote shadow → public**: renames `shadow.*` into `public.*`, drops pre-shadow `public.proposals`/`votes`/`financial_*`, drops 11 dependent RPCs, drops `proposal_trending_24h` mat view.
4. `20260422000001` — fixes the `bill_details_sync_denorm()` trigger body (the promotion moved the function via `ALTER FUNCTION … SET SCHEMA`, which does NOT rewrite body text).

**Known issue:** Migration `0008` was duplicated during early development and renumbered to `0021` to resolve the conflict. Run `supabase migration list --local` to verify your local state matches production.

**After pulling post-cutover:** if your local DB was on shadow, the simplest reset is `supabase db reset --local`, which rebuilds from the full chain.

### Checking Migration Status

```powershell
# List local migration state
supabase migration list --local

# List production migration state
supabase migration list
```

### Refreshing the Local Prod-Clone — `pnpm db:clone:prod` (FIX-912)

One command. Do **not** hand-roll a `supabase db dump` + `psql` restore — that
recipe silently skips the pg_cron, materialized-view, and stamp steps below and
leaves the clone in a state nobody can reason about afterwards.

```powershell
pnpm db:clone:prod -- --dry-run    # sizes, table counts, resolved command — writes nothing
pnpm db:clone:prod                 # the real thing
```

Useful flags: `--jobs N` (parallel restore workers, default 4), `--skip-dump`
(retry a failed restore against the dump already on disk), `--keep-dump`,
`--dump-file PATH`, `--env-file PATH`, `--restore-url URL`.

From a **git worktree**, `.env.local.prod` is a local stub with no password, so
point at the primary checkout:

```powershell
pnpm db:clone:prod -- --env-file C:/Users/Craig/Documents/Civitics/App/.env.local.prod
```

What it does, and why each step is there:

| Step | Why |
|---|---|
| Refuse to run unless `.env.local` is `http://127.0.0.1:54321` | The script TRUNCATEs every public table on its target. Restoring prod data *onto prod* is the catastrophic failure mode, so the guard is structural, not advisory. |
| Warn if prod pipelines are mid-run | `pg_dump` is MVCC-consistent, but a dump pulled mid-nightly is "prod halfway through rewriting itself". Recorded in the stamp; re-run outside the nightly window for a quiescent clone. |
| Preflight privileges **before** truncating | A permissions failure then leaves the DB intact instead of stranded between TRUNCATE and restore. |
| Park `pg_cron`, restore, un-park | pg_cron is live locally. A nightly rebuild firing partway through a multi-GB load corrupts the result silently. Parking uses `cron.alter_job(active := false)` — `cron.job` is owned by `supabase_admin` and grants `postgres` SELECT but *not* UPDATE. Only jobs that were active before are re-activated. |
| Restore as `supabase_admin`, not `postgres` | `pg_restore --disable-triggers` must disable internal RI constraint triggers, which needs SUPERUSER. Local `postgres` owns the tables (enough for TRUNCATE) but is **not** superuser. `entity_comments` has circular FKs, so `--disable-triggers` is genuinely required. |
| Refresh the 13 materialized views | `pg_dump --data-only` does **not** carry matview contents. `CALL refresh_derived_mvs('daily')` + `('weekly')` covers exactly those 13. |
| `VACUUM (ANALYZE)` every public table | A bulk load leaves zero planner stats; local `EXPLAIN` output is worthless without them, and index-only scans need the visibility map set. |
| Write the `pipeline_state` stamp **last** | `pipeline_state` arrives in the dump carrying *prod's* rows, so a stamp written any earlier is clobbered by the restore. |

Everything not in `public` is untouched — in particular `auth.*` survives, so
the local auth-testing harness (FIX-659/660) does not need re-minting. The
database is never dropped and `supabase db reset` is never run.

#### Reading the staleness stamp

```powershell
node scripts/db-query.mjs --local "SELECT value, updated_at FROM pipeline_state WHERE key='local_clone_restore';"
```

```json
{
  "restored_at": "2026-07-27T06:31:00.000Z",
  "prod_project_ref": "xsazcoxinpgttgquwvuf",
  "dump_bytes": 2402000000,
  "tables_restored": 114,
  "cli_version": "pg_dump (PostgreSQL) 18.3",
  "restore_jobs": 4,
  "elapsed": "21m03s",
  "pipelines_running_at_dump": ""
}
```

`restored_at` is the answer to "how stale is local?". `pipelines_running_at_dump`
empty means prod was quiescent; non-empty names the pipelines that were mid-run,
so their tables are a part-way snapshot. **No row at all means the clone predates
FIX-912 and its age is unknown** — refresh before trusting it.

#### Local clone staleness — the trap this exists to prevent

`pg_cron` runs **locally**, on the same schedule as prod. Derived data therefore
keeps rebuilding itself on a stale clone: `data_sync_log` shows recent runs,
matviews show recent refreshes, and the whole database *looks* current while its
source tables are months old. The clone answers confidently and wrongly, and
nothing on the surface says so.

Three separate workstreams paid for this before the stamp existed — the SLD
choropleth could not be developed locally, and a `money_vote_influence` screening
pass had to mark every number it produced "prod-verify before authoring". Check
`local_clone_restore` before trusting local numbers; recency in `data_sync_log`
proves nothing about the sources.

#### Where the clone is ahead of prod

- **LittleSis's ties (cc-549).** The clone restored on 2026-08-10 has had the release and two imports of
  2027-01-02 on top, and its ids switch is on. So its LittleSis ties to officials are 1,220 and all by id,
  where prod's are about 41,500, and it holds some 32,600 `individual` rows of LittleSis's that prod has not.
  Its `entity_connections` are of before until its own external arm runs. The way back is
  `data:restore:littlesis-ties` over `127.0.0.1.20270102T104455Z.undo.gz`; a fresh clone also ends it.

### Data facts worth not rediscovering

- **Showing LittleSis edges on officials again (FIX-1471) is two steps, not
  one,** and they come after the repair's reads hold (§LittleSis's repair): `WITHHOLD_OFFICIAL_EXTERNAL_EDGES = false` in
  `packages/db/src/withheld-edges.ts` AND a gated push of
  `scripts/fix1477-revert-withheld-edges-sql.sql` and
  `scripts/fix1577-revert-content-bearing.sql`, because `find_entity_path` and
  `get_group_connections` (FIX-1477) and `official_is_content_bearing`
  (FIX-1577) carry the cut in their SQL bodies.
  The constant alone fails `withheld-edges-sql.test.ts` on the clone.
- **`officials.party` is a Postgres ENUM named `party`,** and its labels are
  lowercase by definition: `democrat, republican, independent, libertarian,
  green, other, nonpartisan`. Identical on local and prod, and unaffected by a
  clone refresh — lowercase values are not clone drift or a casing bug. Query
  the live list with:

  ```sql
  SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
  WHERE t.typname = 'party' ORDER BY e.enumsortorder;
  ```

### Redefining a live MV — swap, never DROP + CREATE (FIX-1032)

*Moved from `packages/db/CLAUDE.md` by cc-246 (FIX-1346); the rule stays there
as one line.*

Changing the defining query of an MV that a request path reads has exactly one
safe shape. `DROP` + `CREATE … WITH DATA` holds ACCESS EXCLUSIVE for the whole
populate — that is FIX-1032's incident, **442 s of request-path timeouts on
2026-08-13**. `DROP` + `CREATE … WITH NO DATA` avoids the lock but leaves the MV
empty, and `REFRESH … CONCURRENTLY` *refuses* to refresh an unpopulated MV, so
the surface reads empty until the next scheduled refresh. Build a populated twin
and swap it in:

```sql
CREATE MATERIALIZED VIEW public.<name>_new AS <new query> WITH NO DATA;
CREATE UNIQUE INDEX <name>_new_pk ON public.<name>_new (<pk col>);
GRANT SELECT ON public.<name>_new TO anon, authenticated, service_role;
REFRESH MATERIALIZED VIEW public.<name>_new;            -- long; no lock on the live MV
-- then, atomically:
DROP MATERIALIZED VIEW public.<name>;
ALTER MATERIALIZED VIEW public.<name>_new RENAME TO <name>;
ALTER INDEX public.<name>_new_pk RENAME TO <name>_pk;
```

Rules that make it safe:

- **Wrap the cutover in a `DO $$ … $$` block, not `BEGIN; … COMMIT;`.** A `DO`
  block is one statement and so is atomic whether or not the migration file is
  applied inside an implicit transaction; an explicit `BEGIN` inside an already
  open block is a warning, and its `COMMIT` ends the *outer* block.
- **Guard for idempotency** on `to_regclass('public.<name>_new')` and on a
  substring of the outgoing definition, so a re-run is a no-op.
- **Read `pg_depend` first.** A VIEW or RULE on the MV blocks the `DROP` and
  needs its own step. Check `obj_description` and `reloptions` too — a `RENAME`
  carries neither, so re-apply anything the old object had.
- **The ACL comes back on its own.** Supabase's schema-`public` default
  privileges give the new object the same `anon`/`authenticated`/`service_role`
  grants; the explicit `GRANT SELECT` is belt-and-braces.
- **Prove equivalence on a clone, not on prod.** Evaluate both defining queries
  in one snapshot and require `(old EXCEPT new) UNION ALL (new EXCEPT old)` to
  be 0 rows. On prod the two sides were populated at different times, so a delta
  there is staleness — assert only a loose bound before the cutover.
- **Swap against a warm box, in a window clear of the scheduled jobs.** The
  populate is a normal long statement; `pnpm db:push:prod` carries them fine
  (FIX-1030's ran 442 s).

First instance: `20260902120000_fix1134_1032_official_homepage_stats_single_fr_scan.sql`,
swapping `official_homepage_stats_mv` (37,294 rows) on prod 2026-09-02 22:47 UTC.
What it actually cost, so the next one can be planned rather than guessed:

- **44 s end-to-end** through `pnpm db:push:prod` — ~41 s of populate (a Parallel
  Seq Scan of the 4,932 MB `financial_relationships` heap) and a sub-second
  cutover.
- **Zero lock waiters at every sample.** A 15 s poll of `pg_stat_activity`
  across the whole window showed `wait_event_type='Lock'` = 0 and no ungranted
  relation locks — the live MV kept serving reads throughout. That is the whole
  point of the pattern, and it is the measured contrast with FIX-1032's 442 s.
- **The census came back identical**: same ACL
  (`{postgres,anon,authenticated,service_role}=arwdDxtm`, restored by default
  privileges without any explicit grant being load-bearing), same `_pk` index
  name, `reloptions`/`COMMENT` still null, `pg_depend` still just the index, no
  leftover `_new`.
- **PostgREST needed no schema reload** — an anon read of the swapped MV
  returned 200 with the right columns immediately. Same name + same column set
  means the schema cache never notices the new OID.
- **The pre-cutover delta was explainable to the row.** 431 of 37,294 officials
  differed; `votes` had gained 3,017 rows across exactly 431 distinct officials
  since the old MV's 06:00 build, and `financial_relationships` had zero writes
  to officials in that window. Staleness, not disagreement — which is what the
  loose bound is there to let through.
- Side benefit worth knowing: a fresh populate compacts. The MV went 770 -> 385
  pages (8,608 kB -> 4,272 kB), because the old heap carried refresh bloat.

### Retiring or pausing a pg_cron job (FIX-1059)

*Moved from `packages/db/CLAUDE.md` by cc-246; the rule stays there as one
paragraph.* Any `cron.unschedule(...)` or `cron.alter_job(..., active := false)`
on a job whose procedure writes `data_sync_log` lands a
`public.rollup_watch_overrides` row in the SAME migration.

`list_scheduled_rollup_pipelines()` derives its watch list from
`data_sync_log`, so a retired job's pipeline stays in the census for the whole
90-day lookback with nothing recording *why*. `recipient_count_reconcile` is the
worked example: FIX-736 unscheduled `ec-recipient-count-reconcile` on 2026-07-05
and the retirement was written down nowhere, so the registry carried it as live
at a fabricated 168h `default` cadence for six weeks. It only escaped paging
because FIX-977b had separately NULLed the `default` escalate threshold.

```sql
INSERT INTO public.rollup_watch_overrides (pipeline, retired_at, note)
VALUES ('<pipeline_name>', now(), 'Why it was retired, and what replaced it.');

-- or, for a deliberate pause you intend to undo:
INSERT INTO public.rollup_watch_overrides (pipeline, held_since, hold_reason, note)
VALUES ('<pipeline_name>', now(), 'short reason', 'longer context + the FIX id');
```

Rows in that table are **declarations, never measurements** — they say what a
human decided. A declared pipeline stays LISTED in the registry with
`retired`/`held` set and both thresholds NULL; it is never dropped, because
dropping it would narrow the watch list, which is the FIX-977 defect wearing a
different hat (`detector-coverage.test.ts` pins registry ⊇ census). The table
also carries an optional `cadence_hours` for asserting a cadence the schedule
cannot express.

Anything the canary finds that is NOT declared — pg_cron rows, no active job,
no override row — appears in the registry's top-level `orphans` array and in the
nightly canary email as report-only. That list is the backlog of retirements
nobody wrote down.

**The table has a second writer as of FIX-1177/1172 (cc-133): `claimProdSession()`.**
A supervised prod session holds every GUARDED pipeline for its duration
(`held_since` + `hold_reason` prefixed `prod session held: `) and clears its own
holds on release, so a long landing no longer reports
`stale rollup: financial_entity_totals_refresh` at the operator causing it. Two
consequences for anyone writing a row by hand:

- **A human hold wins.** The session's upsert skips a row that already has
  `held_since` set, and its release clears only rows whose `hold_reason`
  carries the session prefix. Your hold and your reason survive a session.
- **A leftover session hold is a canary finding**, `prod_session_hold_stale`
  (report tier) — because a hold suppresses both thresholds, so one nobody is
  behind has blinded the instrument. The next claim sweeps it. See
  `docs/ops/prod-holds.md`.

The table's own COMMENT still says "Read only by
`list_scheduled_rollup_pipelines()`", which was true when FIX-1059 wrote it and
is now stale in two ways: `canary-prod-session.ts` reads it, and
`claimProdSession()` writes it. The comment is migration text and is left as it
is rather than rewritten in place; this paragraph is the correction.

### The canary's cadence: override, then job_registry (FIX-1317)

**Live on prod since 2026-12-11 03:13:11–17Z (cc-394), one class-P push of two
files:** `20261211001000_fix1317_canary_reads_job_registry.sql` (file 1:
`list_scheduled_rollup_pipelines` `56287b11…` → `b0cf44e0…`, ten rows give up
their copy, seven re-noted) and `20261211002000_fix1317_2_sweeps_take_registry_cadence.sql`
(the five monthly sweeps to NULL). Head `20261211002000` / 598. Prod's answer
before the push is `docs/audits/2026-12-11-fix1317-prod-before.json`. After
it: 55 pipelines and no orphan, as before. The ten read `registry` with every
number unchanged, and the five read 730 h from the registry (report 1,116 →
1,095 h, escalate 1,860 → 1,825 h). No other threshold moved. **A returned
job's dial is now one write, to `job_registry.deadline_rule`**: no override
row copies it.

**Rollback, in this order:** since cc-442, FIX-1516's two first
(`scripts/fix1516-revert-watch-rows.sql`, then
`scripts/fix1516-revert-canary-clock.sql`, below): FIX-1317's reverts guard on
`b0cf44e0…`, which only FIX-1516's clock revert restores. Then
`scripts/fix1317-revert-sweeps-registry-cadence.sql`,
then `scripts/fix1317-revert-canary-reads-registry.sql` (it refuses while the
sweeps read the sweeps file's note), and only then any of fix1316's, fix1321's
or fix1327's reverts. fix1316's and fix1321's guard on the copy's
`cadence_hours` (12, 24), which only FIX-1317's revert restores. fix1327's
guards on the crawls' 24 and its own prefix, which FIX-1317 keeps, but it
rewrites the crawls' notes, and FIX-1317's revert reads those by md5.

**Timed on prod (H6, cc-394):** `EXPLAIN (ANALYZE)` through db-query as
`postgres`, with parallel workers off. It read 1,045.2 / 1,019.5 ms before the
push and 1,022.4 / 1,022.8 ms after. Until FIX-1497 the canary read the
function through PostgREST as `service_role`, which has no `rolconfig`, so it
ran under `authenticator`'s `statement_timeout=8s`. On a timeout the canary fell
back to its 1-entry literal with one log line.

**The canary's read of it (FIX-1497, cc-401).** `fetchRollupRegistry()` reads
`SELECT public.list_scheduled_rollup_pipelines()` by direct pg, through
`withClient(buildDbUrl(), …)` (the FIX-1224 path). That is `postgres` over the
session pooler, with `statement_timeout = '30s'` on the session and a 15 s
connect timeout. On an error it tries once more after 5 s. A 0-pipeline answer
is not retried. If both attempts fail, or the answer lists nothing, the run
still judges the 1-entry literal, and it also pushes `rollup_registry_fallback`.
Its detail carries the error text, the count judged, and the last good count
when the previous run's row holds one. It is `report` on a first fallback and
`escalate` when the run before carried it too. One repeat is the bar, not the
7-run STILL RED floor. Every meta row records the read as
`metadata->'rollup_registry'` = `{source: registry | fallback_literal,
pipelines, read_ms, attempts}`. `read_ms` is the SELECT's own time, with the
connect excluded, so it reads beside the EXPLAIN numbers above. The log line
`rollup registry: N pipeline(s) (…)` carries the same values and the path.
PostgREST stays the path only when `buildDbUrl()` cannot compose a DSN (no
`SUPABASE_DB_PASSWORD`). The read and the classifier are in
`packages/data/src/scripts/canary-rollup-registry.ts`.

**A fallback run carries the last verdict forward (FIX-1503, cc-492).** Such a
run judges one pipeline, so until then every other stale rollup read as cleared
that night and as new on the next good run: an ESCALATE email for conditions
that never changed.
- **What is carried.** Every `rollup:` condition the run has no answer for, and
  every `orphan:` one, goes back into its row as it stood: tier, severity,
  detail, unchanged count. It is marked `carried: {since, aged_hours}`, where
  `since` is the first run that carried it. It is neither new nor recovered, and
  an escalating one keeps the run red.
- **How it reads.** `[CARRIED]` in the email's list, and `not judged since
  <instant>; the verdict before it is carried` after its text there, in
  `failures` and in the log.
- **The next good run** compares with what was carried and adds `aged_hours` to
  a rollup's severity first: that number is hours since it completed, so it
  grows by itself on a night nobody looks.
- **Three in a row.** `rollup_registry.fallback_runs` counts them and
  `fallback_since` names the first. The third raises `rollup_registry_unread`
  (escalate), once. The remedy is the registry read, not the rollups.
- **A held pipeline's rate regression** keeps the `report` tier the last run
  gave it, because a fallback run cannot read who is held.
- **Not covered:** a fallback run that also could not read the row before it has
  nothing to carry, and the next good run reads every stale rollup as new. The
  email says so (`No prior canary verdict was readable`) on the fallback night.

The code is `packages/data/src/scripts/canary-carry.ts`.

**As built by cc-371, the file refused on prod (cc-380, 2026-12-09).** Five of the ten C4
rows carry a note on prod that is not the clone's: contract-flow, donor-party,
group-donor, run_rule_taggers and treemap. Each conversion file (FIX-1378,
FIX-1380, FIX-1382) wrote its rate verdict into the note in SQL, from the
database it ran on. So prod's notes quote prod's verdicts, and the clone's
notes quote the clone's. Every byte before the verdict is the same, and so is
`cadence_hours` on all seventeen rows. C4 guards on the md5 of the clone's note
and writes a literal new note, so on prod it would RAISE on those five rows.
Its literal notes would also carry the clone's verdicts. The registry side of
C4 (C2 equals the copy) holds on prod for all ten, and C5 passes. The push
needs C4 and its revert rebuilt so they read the note in two parts: the
prefix through the mirrors clause, and the verdict tail. Prod's rows and the
five notes are in `docs/audits/2026-12-09-fix1317-prod-before.json`.

**Rebuilt by cc-390 (2026-12-10), held until cc-394.** C4 now reads each of the ten
notes in parts: its lead, the mirrors clause and its one `Revert:` pointer.
It writes the lead, the registry clause, and the rest of the row's own note
with this file's revert put in front of the pointer. So each database keeps
its own verdict. The revert applies the inverse. Read on prod read-only
(04:57Z): no bad row, 10 matched in C4 and 7 in C5, and the replacement and
its inverse give 30 `true` → `docs/audits/2026-12-10-fix1317-guards-on-prod.md`.
The sweeps file was built and held beside it, and is now
`20261211002000_fix1317_2_sweeps_take_registry_cadence.sql`. It takes the five
monthly sweeps to NULL, so they read 730 h from the registry (report 1,095,
escalate 1,825). File 1's C5 admits that state, so file 1 after it writes
nothing.

`list_scheduled_rollup_pipelines()` takes `cadence_hours` from
the first that exists (its `cadence_source` in brackets):

1. the `rollup_watch_overrides` row's `cadence_hours` (`override`);
2. `job_registry` (`registry`): over the pipeline's `runner = 'pg_cron'` rows, a
   `by <cron>` rule reads `cron_cadence_hours()` of its cron text and a
   `stale_after <n> <unit>` rule its interval in hours. Several rows give the
   smallest, rounded to 2 places as a schedule's is. An `at …` or
   `dead_tuples …` rule, and every `github_actions` row, give nothing: a
   request-gated walker rests on `next_due_at` by design (FIX-1460), and its
   2-hour rule would page on a correct rest;
3. the correlated cron schedule (`cron_schedule`);
4. the observed median between closures (`observed_median`);
5. 168 (`default`).

A pipeline that step 2 gives a cadence is never an orphan, with or without an
override row. So a returned job needs no row, and its dial is one write:
`job_registry.deadline_rule`. The orphan class becomes pg_cron rows, no active
job, no override row and no registry cadence.

What landed with it:

- **Ten rows give up their copy:** `cadence_hours` NULL, and the note says the
  registry is the source. The rows stay, because a hold or a retirement is
  written there. They are agency-staffing, contract-flow, donor-party, donor-rollup
  (12), fe-inbound (24), group-donor, vote-stats (24), treemap, refresh_derived_mvs
  (24, the smaller of daily and weekly) and run_rule_taggers (24, the same).
- **Seven keep their number in file 1.** The two crawls stay at 24: that is
  the cycle's cadence, and the registry rule is the unit's. File 1 kept the five
  monthly sweeps at 744. The sweeps file then gave that up for the registry's
  730 (`cron_cadence_hours()` of `by … 1 * *`), which moved report
  1,116 → 1,095 h and escalate 1,860 → 1,825 h. A healthy month's longest gap
  is 744 h, under both.
- **No other threshold moved.** Each file's read-back compares the function's
  answer before and after inside its own transaction and RAISEs if any key
  moves outside its own change.
- **Revert order:** above. Every note keeps its `FIX-NNNN (cc-NNN) — `
  prefix, so the older reverts still find their row.

**A walker's rest (FIX-1516).** `crs-summaries` is a request-gated walker.
Its `job_registry` row is `github_actions`, `stale_after 2 hours`. A run with
nothing to take closes `complete` with `metadata.next_due_at`: the oldest ask
still without a summary, plus `REASK_AFTER_DAYS` (7 d,
`packages/data/src/scripts/backfill-crs-summaries.ts`). The dispatcher rests
the row on that instant, so a rest can last up to 168 h. Step 2 above gives a
`github_actions` row no cadence, and step 3 finds no cron job, so the walker
fell to step 4: the median of its own 15-minute bursts. That was 2.25 h,
support 14, so it reported past 3.4 h and escalated past 5.6 h. It escalated
the whole of the 12-11 14:51Z → 12-17 08:26Z rest. 14 of the 21 canary rows
since 12-01 that carried the key were at `escalate`, and every
`sync-canary-check` run since 12-10 failed (cc-408).

- **The row:** `rollup_watch_overrides` `congress_crs_summaries`,
  `cadence_hours` 72, source `override`. It reports past 108 h and escalates
  past 180 h, the longest rest (168 h) plus 12. An override escalates at
  2.5 × with no support test.
- **Live on prod since 2026-12-15 02:17:23–28Z (cc-420),** one class-P push of
  `20261215001000_fix1516_crs_summaries_watch_cadence_72.sql`. Head
  `20261215001000` / 600. Prod held no row before it
  (`docs/audits/2026-12-15-fix1516-prod-before.json`). No other pipeline's
  threshold moved: the file's read-back compares the whole answer before and
  after in its own transaction, and RAISEs.
- **What it gives up:** a walker that has died is reported after 4.5 days and
  escalates after 7.5.
- **Revert:** `scripts/fix1516-revert-crs-watch-cadence.sql`, under the gate
  (its header has the run line). It DELETEs the row. After FIX-1516's file 2
  it finds no row.
- **It was a stop-gap, and the row is gone.** FIX-1516's file 2 deleted it on
  prod at 08:18Z 12-19 (cc-442, below). The walker now reads its registry
  cadence, 24 h (report 36, escalate 60), on its due instant.
- **The first two runs after the row (cc-422, `scripts/canary-read-runs.sql`):**
  05:00:55Z 12-15 (`workflow_dispatch`): **no `rollup:congress_crs_summaries`
  key** (crs 86.2 h), conclusion `failure` on `vm_degraded:entity_tags` (39.8 %).
  00:48:36Z 12-16 (the `0 5` cron, 19.8 h late): **no crs key** (106 h),
  conclusion `failure` on `vm_degraded:entity_tags` (37.8 %). Both read the
  registry, none fell back.

**The repair, live on prod since 2026-12-19 08:18:19.804–28.072Z (cc-442;
FIX-1516 recorded on prod 12-20 (cc-444)).** Built
and held by cc-440 in `supabase/held-fix1516/`; cc-442 moved both into
`supabase/migrations/` (one `git mv` each, the SQL unchanged) and pushed them
as one class-P push, file 1 first, under the gate's claim (8.3 s). Head
`20261219004000` / 608. File 1 alone is a complete state.

- **W1.** A walker is a `job_registry` row, never a name: `runner =
  'github_actions'` and a `stale_after` rule the registry pattern reads.
- **W2.** `check_rollup_freshness` judges a walker from the latest of its
  newest `complete` or `partial` row's end, that row's `next_due_at` (capped
  at the row's end + 14 d; a stamp of another shape is no stamp), and a later
  held skip. Every answer gains `clock_at` and `clock_source`. A pipeline that
  is not a walker answers as today, key for key.
- **W3.** The list's step 2 admits `github_actions` rows: `by <cron>` reads as
  a `pg_cron` row's (the nightly: 24 h), and a walker's `stale_after` reads
  `GREATEST(<its hours>, 24)`. A walker reports 36 h and escalates 60 h past due.
- **W4.** A walker's closure is a `complete` or a `partial` row.
- **M1.** A cadence the function guessed (`default`, or `observed_median` with
  support under 4) gives no report threshold, as it already gave no
  escalation. The pipeline stays listed.
- **F1 (file 2).** `rollup_watch_overrides` `fec_bulk` at 168 h (report 252,
  escalate 420). A code gate starts it, not a schedule: `shouldRunFecBulk`
  (`packages/data/src/pipelines/fec-hold.ts`). A declaration, not a stop-gap.
- **F2 (file 2).** cc-420's 72 h `congress_crs_summaries` row is deleted, and
  the walker reads 24 h from the registry on its due instant.
- **The files.** `20261219003000_fix1516_1_canary_judges_on_what_starts_a_pipeline.sql`
  (`check_rollup_freshness` `49aaca4f…` → `d318b49e…`,
  `list_scheduled_rollup_pipelines` `b0cf44e0…` → `93f5950c…`;
  `check_rollup_freshness_batch` `02a290dd…` untouched) and
  `20261219004000_fix1516_2_fec_bulk_declared_crs_row_deleted.sql`. PIN_LINEAGE
  (`packages/data/src/__tests__/lib/migration-text.ts`) carries `b0cf44e0…` →
  `93f5950c…`.
- **The moves, as prod printed them.** File 1 moved 8 of 55 entries:
  - `congress_vote_rolls` observed_median 2.08 (3.1 / 5.2) and
    `congress_bill_details` observed_median 12.08 (18.1 / 30.2), the walkers,
    now registry 24 (36 / 60);
  - `nightly_cron` observed_median 22.75 (34.1 / 56.9) → registry 24 (36 / 60),
    its `by 0 21 * * *` row;
  - M1 (report → none): `agency_enrichment` (support 2), `congress_votes_reread`
    (3), `jurisdictions_seed` (default), `official_person_links` (3),
    `officials_former_members` (1).
  File 2: `congress_crs_summaries` override 72 (108 / 180) → registry 24
  (36 / 60), and `fec_bulk` observed_median 83.11 (124.7 / 207.8) → override
  168 (252 / 420). No other entry moved; the batch matched the loop on all 55.
- **Each walker's clock at the push:** `congress_bill_details` `next_due_at`
  19:25:59.881Z 12-19, `congress_vote_rolls` 18:07:42.889Z 12-19,
  `congress_crs_summaries` 08:31:16Z 12-24, each fresh with a negative
  `hours_since_complete`.
- **Rollback, in this order:** `scripts/fix1516-revert-watch-rows.sql`, then
  `scripts/fix1516-revert-canary-clock.sql`, which refuses while file 2's
  `fec_bulk` row stands. Each header carries its gated run line. FIX-1317's
  reverts, if wanted, after both.
- **E1 and C1 (cc-440) now meet the new bodies.** E1: the EDGAR daily's quiet
  day closes `complete` (§The EDGAR daily 13D/G scan). C1: the canary's rollup
  line reads `due <clock_at> (<h>h past, …)` on a walker's clock
  (`packages/data/src/scripts/canary-rollup-clock.ts`); prod's answer carries
  `clock_at` / `clock_source` from the push on.
- **Recorded on prod 12-20 (cc-444):** the canary's first runs on the new
  bodies, read with `scripts/fix1516-read-push.sql`,
  `scripts/canary-read-runs.sql` C1 and `scripts/fix1516-read-first-runs.sql`.
  10:22Z 12-19 (schedule, `success`: no condition, the four 05:00Z 12-19
  `rollup:` conditions logged `recovered`, alert `RECOVERED`), 05:00Z 12-20
  (`workflow_dispatch`, `success`) and 10:28Z 12-20 (schedule, `success`),
  each stamped `registry` / 55 with no `rollup:` condition. The walkers ran at
  most 0.08 h past due; Saturday's landing hold held none. The EDGAR daily's
  first quiet day (21:07Z 12-19) ended `complete`, 0 rows, `no_filings` true,
  and the canary judged it fresh. FIX-1516 is closed by that record.
- The clone rehearsal's moves, cases (a) and (d) and Phase 0's reads are in
  `docs/audits/2026-12-19-canary-census.md` §The repair, built and held (cc-440);
  prod's answer before and after the push in §The repair, pushed (cc-442).

### The canary's rate line (FIX-978, FIX-1315, FIX-1338) and converting a cutover hold

`check_pipeline_rate_regression()` rates each pipeline's `complete` runs in
seconds per 1k rows of work, and judges the last 3 against its own 90-day
P90 × 2. `sustained_regression` means even the best recent run is above the
line; it escalates only with ≥ 5 baseline runs.

- **The denominator follows the body's write mode (FIX-1338, from
  `20261104000000`).** Work is `metadata.desired_rows` when the body stamps
  it (digits only, > 0), else `rows_inserted + rows_updated`. A merge-mode
  body writes only its delta, and its cost is the scan over the desired set.
  Each element names its recent window's `denominator`: `desired_rows`,
  `rows_written` or `mixed`. A new merge-mode body should stamp
  `desired_rows`. Then it rates correctly with no change to the check.
- **Membership.** A row is rated when it stamps `source = 'pg_cron'`, OR it
  stamps no source and its pipeline has a `job_registry` row. Any other stamp
  stays out, registry or not. `agency_staffing_rollup_refresh` stamps
  `pg_cron/backfill`, so the check never rates it. It sits outside D3 until
  FIX-1317 decides membership (Craig 11-03 #2 (a)).
- **A hold demotes, it does not hide (FIX-1315).** `canary-rate.ts` reports a
  held or retired pipeline's regression at `report`. When the hold converts,
  the same key escalates again on its next run.
- **Converting a cutover hold.** A FIX-1311 cutover hold converts to a
  cadence row (`held_since` / `hold_reason` NULL, `cadence_hours` N, never
  deleted) on two conditions. Its first dispatched slot must land a complete
  terminal row (the receipt), and the rate verdict must not be
  `sustained_regression`. The conversion file reads the verdict IN SQL, from
  the body the same push installs first, and quotes it in the note.
  `cadence_hours` mirrors the registry rule (24 for a daily, 168 for a
  weekly, 744 for a monthly) until the canary reads `job_registry.deadline_rule`
  (FIX-1317, live on prod since 12-11: §The canary's cadence; a conversion
  written after it need not copy the rule). The shape is `20261027001000_fix1355_…`, then
  `20261104001000`–`20261104004000` (FIX-1378). The conversion is gated on
  the row, not the wall: a `complete` row above its band still converts and
  gets its own FIX (FIX-1384, FIX-1385). The revert,
  `scripts/fix1378-revert-convert-cutover-holds.sql`, restores FIX-1311's
  text byte-for-byte.
  - Converted so far:
    - refresh-derived-mvs-daily 24 (FIX-1355, on prod).
    - run_rule_taggers 24, and donor-party / treemap / agency-staffing 168 (FIX-1378).
    - group-donor 168 (`20261104006000`, FIX-1380, cc-255). Its revert is
      `scripts/fix1380-revert-convert-group-donor-hold.sql`.
    - contract-flow 168 (`20261106000000`, FIX-1382, cc-263). Its revert is
      `scripts/fix1382-revert-convert-contract-flow-hold.sql`.
    - The five monthly sweeps 744 (`20261107000000`, FIX-1383, cc-263). Its
      revert is `scripts/fix1383-revert-convert-five-sweeps-holds.sql`.
    - All eleven of those are on prod since 11-07.
  - Left of the FIX-1311 holds: officials and the MV vacuum series, which MOVE
    rather than convert.
  - **A rate step is not always a slowdown.** group-donor's s/1k rose ~10× on
    10-07 because rows written fell 542k → 47,208 at the same ~100 s wall. Read
    the rows beside the verdict before you call one a regression.

### Merging `financial_entities` rows — the FK-rewrite sequence (FIX-271, FIX-381)

*Moved from `packages/db/CLAUDE.md` by cc-246; the rule and "When to extend
this list" stay there.* Run `pnpm --filter @civitics/data data:audit-fe-fk-surface`
first: it is the source of truth for which tables reference an FE row, and its
reports land at `docs/audits/<date>-fe-fk-surface-audit-{local,prod}.md`.

[supabase/migrations/20260514000001_cross_source_backfill.sql](../supabase/migrations/20260514000001_cross_source_backfill.sql)
is the canonical end-to-end FK-rewrite migration (FIX-271). Mirror its
execution sequence:

1. `_loser_remap` temp table flat `(loser_id → winner_id)`.
2. `financial_relationships` — **set-based DELETE+INSERT** aggregating by
   `(type, new_from_id, to_type, new_to_id, cycle_year)` to dedupe the
   `_relcycle_unique` UNIQUE before insert. Straight UPDATE collides.
3. `external_relationships` — straight UPDATE (UNIQUE is `(source, source_id)`).
4. `external_source_refs.entity_id` — straight UPDATE (UNIQUE is `(source, external_id)`).
5. Hard-FK rewrites — straight UPDATE: `edgar_companies`,
   `edgar_executive_officers`, `edgar_major_shareholders`,
   `irs990_filings`, `irs990_officers`, `irs990_grants_out.matched_entity_id`,
   `financial_entities.parent_entity_id` (self-ref).
6. `entity_tags` + `enrichment_queue` (added per FIX-381) — see below.
7. Winner row merge — sum totals, longest `display_name`, best metadata jsonb.
8. DELETE losers.
9. TRUNCATE `entity_connections`; downstream rebuild repopulates.

`page_views` also carries free-TEXT discriminators but holds 0 FE rows
(analytics, stale-OK; skip). `notifications` + `user_follows` discriminate on
the ENUM `follow_entity_type(official, agency)` — FE is forbidden at the type
system; skip. The 2026-05-25 twelve-table surface table is in
`docs/archive/claude-md-db-2026-10-24.md`; re-run the audit rather than trust it.

Step 6, after step 5 (hard-FK rewrites) and before the winner-merge step:

```sql
  -- ── 6a. entity_tags rewrite (FIX-381) ──────────────────────────────────
  -- UNIQUE (entity_type, entity_id, tag, tag_category) → low collision risk.
  -- A loser row tagged 'pharma' and a winner row also tagged 'pharma' would
  -- collide. Pre-delete colliding loser rows; the winner's tag survives.
  WITH dupes AS (
    SELECT et_loser.id
      FROM public.entity_tags et_loser
      JOIN _loser_remap lr ON lr.loser_id = et_loser.entity_id
      JOIN public.entity_tags et_winner
        ON et_winner.entity_id   = lr.winner_id
       AND et_winner.entity_type = et_loser.entity_type
       AND et_winner.tag         = et_loser.tag
       AND et_winner.tag_category = et_loser.tag_category
     WHERE et_loser.entity_type = 'financial_entity'
  )
  DELETE FROM public.entity_tags WHERE id IN (SELECT id FROM dupes);

  UPDATE public.entity_tags et
     SET entity_id = lr.winner_id
    FROM _loser_remap lr
   WHERE et.entity_type = 'financial_entity'
     AND et.entity_id   = lr.loser_id;

  -- ── 6b. enrichment_queue rewrite (FIX-381) ─────────────────────────────
  -- UNIQUE (entity_id, entity_type, task_type). entity_id is TEXT — cast
  -- the UUIDs from _loser_remap. A loser + winner both having a pending
  -- 'tag' row for the same task_type would collide; drop the loser's
  -- (the winner's row stays in the queue).
  WITH dupes AS (
    SELECT eq_loser.id
      FROM public.enrichment_queue eq_loser
      JOIN _loser_remap lr ON lr.loser_id::text = eq_loser.entity_id
      JOIN public.enrichment_queue eq_winner
        ON eq_winner.entity_id   = lr.winner_id::text
       AND eq_winner.entity_type = eq_loser.entity_type
       AND eq_winner.task_type   = eq_loser.task_type
     WHERE eq_loser.entity_type = 'financial_entity'
  )
  DELETE FROM public.enrichment_queue WHERE id IN (SELECT id FROM dupes);

  UPDATE public.enrichment_queue eq
     SET entity_id = lr.winner_id::text
    FROM _loser_remap lr
   WHERE eq.entity_type = 'financial_entity'
     AND eq.entity_id   = lr.loser_id::text;
```

### Retiring a member's other-office stub — `--adopt-prior` (FIX-1288, FIX-1302)

Some sitting members have a second `officials` row: a candidate stub that holds
the FEC id of an office they held or ran for earlier. `--adopt-prior` retires
the stub under its member. The member keeps the live id and adds the stub's id
to `source_ids.prior_fec_candidate_ids`. The stub's FR rows move to the member,
and the stub's id goes to `merged_fec_candidate_ids`. It is a `--manifest`
option, and every row needs a non-empty `evidence` cell. The class-A manifest is
`docs/audits/2026-10-11-fix1189-class-a-adopt-prior-manifest.tsv`.

```bash
cd packages/data
pnpm run data:merge:official-dupes -- --manifest <tsv> --adopt-prior --defer-tails            # dry run: runs the DML, rolls back
pnpm run data:merge:official-dupes -- --manifest <tsv> --adopt-prior --defer-tails --apply
```

**The first-name override.** The gate compares the first three letters of
each side's first name. The FEC candidate file stores the legal first name, so
Bill Cassidy (BIL) and his stub William Cassidy (WIL) disagree. Under
`--adopt-prior`, and for an adopted pair only, a refusing key is overridden when
`legislators-current.json` lists **both** the member's live id and the pair's id
under the member's bioguide (`source_ids.congress_gov`). The run reads that file
once, before its transaction, the way O1 does. Pass `--legislators-file <path>`
to use a saved copy instead. Each override prints one `OVERRIDE` line with the
name, both keys, the bioguide and the listing. A pair with no bioguide, or
whose listing lacks either id, stays refused, and the reason says why. Every
other gate check still applies.

**The collision classes.** Some colliding pairs share
`(relationship_type, from_id, cycle_year)`. For an adopt-prior pair, each one
is classed (`packages/data/src/scripts/adopt-prior-rules.ts`):

- **stale.** The member's row was last updated before the stub's row was
  created. It is residue of an earlier binding. The fresher row stays and the
  other is deleted.
- **ie_duplicate.** Not stale, the type is `ie_support` or `ie_oppose`, and the
  amounts are equal or within 2 % of the larger. It is one filing written under
  two ids. The fresher row stays and the other is deleted. They are never summed.
- **live.** Everything else, including a donation pair equal to the cent. The
  member's row takes the writer's merge: amount + amount, `tx_count` +
  `tx_count`, and the later `occurred_at`. The stub's row is deleted. Every
  other field keeps the member's value.

A pair that is not adopt-prior keeps the older rule (the fresher row stays) for
every collision. The 2 % band and "sum an equal donation pair" are one
constant each, `DUPLICATE_BAND_BP`.

**The money check.** The run prints a table by type and class, with pairs,
dollars deleted and dollars summed. For donation, ie_support and ie_oppose,
it then checks that each type's drop equals exactly the deleted `stale` and
`ie_duplicate` losers. Summed `live` pairs conserve to the cent. Any
difference rolls the run back.

**The prod run (cc-293, 2026-11-20).** The class-A manifest ran on prod from the
primary's `packages/data` as `data:merge:official-dupes:prod`. Measured walls:

| | dry run | apply | clone (cc-289) |
|---|---|---|---|
| claim held | 02:15:48 → 02:27:56Z | 03:00:05 → 03:54:15Z | — |
| collision build | 277 s | 323 s | — |
| move UPDATE (42,876 rows) | 250.6 s | 242.0 s | 48.9 s (13,476) |
| merge transaction | 720 s | 773 s, committed 03:13:06Z | — |
| `donor_rollup_rebuild_recipients(44)` | — | 1,018.1 s | 40 s |
| FE totals, 31 chunks | — | 348 s | ~12 s (22) |
| donor-party, 31 chunks | — | 1,054 s | ~85 s (22) |
| total | 12 m 10 s | 54 m 11 s | 1 m 21 s / 2 m 40 s |

- **The donors:** 150,649.
- **The box:** io ran 84–90 % from the collision build to the end of the
  tails; load1 stayed ≤ 2.
- **The watermark:** a moved row's `updated_at` is the transaction's start, so
  the merge must commit inside `civitics.watermark_lag_seconds` (unset on prod,
  so 3,600 s). Read the dry run's merge wall first: it is the measured write.

### Regenerating `database.ts` (`pnpm db:types`)

*Moved from `packages/db/CLAUDE.md` by cc-246; the rule stays there.*

`pnpm db:types` is `supabase gen types typescript --project-id …` — it generates
from **prod**. That is the right default and the committed file is prod-faithful.

Generate from **local** instead when a migration is on disk but not yet applied
to Pro and the app must typecheck first (`supabase.rpc("new_fn")` fails
typecheck until the `Database` type knows the function):

```bash
# --workdir is REQUIRED from a worktree: the CLI locates the running stack by
# the project id derived from the workdir, and a worktree is not where the local
# stack was started. Without it: "supabase start is not running".
supabase --workdir /path/to/primary/checkout gen types typescript \
  --db-url "postgresql://postgres:postgres@127.0.0.1:54322/postgres" > /abs/path/local.ts
```

Write the temp file to an **absolute** path — Node on Windows resolves `/tmp/x`
to `C:\tmp\x`.

**The local gen differs from the prod gen by four artifacts, none of them
schema.** Do **not** overwrite the committed file with the local gen. Measured
2026-09-19 (CLI 2.78.1), a local gen against a clean clone is 50 insertions / 14
deletions against the committed file, and every one of them is an artifact:

| # | artifact | lines | fix |
|---|---|---|---|
| 1 | local gen OMITS the `__InternalSupabase` `PostgrestVersion` header | −4 | splice the committed header back on |
| 2 | local gen ADDS a `graphql_public` schema block to `Database` | +24 | the same splice drops it |
| 3 | local gen ADDS `graphql_public` to the `Constants` export | +4 | strip it — see below |
| 4 | generic-constraint parentheses differ by CLI version (`TableName extends (X extends … : never) = never` vs the same unparenthesised) | 10 pairs | leave alone; a prod-side `db:types` flips it straight back |

Splice the committed header onto the local `public` schema:

```js
const marker = "\n  public: {";   // unique — "graphql_public" is followed by "graphql_public:"
merged = committed.slice(0, committed.indexOf(marker)) + local.slice(local.indexOf(marker));
```

**The `Constants` `graphql_public` entry is MULTI-LINE as of CLI 2.78.1:**

```
  graphql_public: {
    Enums: {},
  },
```

not the single-line `graphql_public: { Enums: {} },` an older regex was written
for. A regex for the single-line shape matches **nothing** and the churn lands in
the commit silently. **Assert after stripping** rather than trusting the replace:

```js
if (/graphql_public/.test(merged)) throw new Error("graphql_public survived the strip");
```

**The local clone carries objects prod does not.** Proof/audit sessions leave
scratch tables on the local Docker clone. A wholesale splice pulls them into
`database.ts`, where they are indistinguishable from real schema. Before
generating, check:

```bash
node scripts/db-query.mjs --local "SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND relname LIKE '\_%' ORDER BY 1;"
```

and confirm each hit against prod by name before deciding it is scratch — some
underscore-prefixed tables are real (`_drb_chunk_fe`, `_drb_donor`, `_drb_fe`,
`_drb_targets` exist on prod and belong in the generated types). 2026-09-19
dropped ten local-only scratch tables (`_eq_a`, `_eq_b`, `_eq_c`, `_eq_before`,
`_proof_ref_br`, `_proof_ref_odrmv`, `_proof_ref_odt`, `_proof_ref_sa`,
`_proof_ref_sd`, `_proof_ref_tm` — 916 MB), which took the local-gen diff from
392/10 to 50/14. `_proof_recips` is still there and still local-only.

**When the real change is small, patch the committed file surgically instead of
splicing.** Then the diff is only what you added, which is also what the future
prod-side gen produces.

---

## Pipeline Operations

Pipelines run as Node.js scripts in `packages/data/`. They are NOT part of the Next.js build.

### Available Pipelines

| Script | What it does | Cost |
|--------|-------------|------|
| `data:congress` | Congress.gov → officials + votes | Free |
| `data:fec-bulk` | FEC bulk files → financial_relationships | Free |
| `data:usaspending-bulk` | USASpending.gov bulk archives → financial_relationships (contract/grant), both categories; `-assistance` for grants only; `:prod` for a supervised prod run (claims the session; see `packages/data/CLAUDE.md` → USASpending) | Free |
| `data:bill-details` | Congress.gov → sponsor, cosponsors, actions, titles, introduced dates of federal measures (FIX-1452; see "The bill-details walker" below) | Free |
| `data:vote-rolls` | clerk.house.gov / senate.gov → each federal roll's own totals, result, title and majority requirement into `vote_rolls` (FIX-1448; see "The vote-rolls walker" below) | Free |
| `data:regulations` | Regulations.gov → proposals | Free |
| `data:districts` | Census TIGER → congressional and state legislative district rows with their boundaries (annual; see `packages/maps/CLAUDE.md` §Spatial queries) | Free |
| `data:maps:bake` | Census cartographic boundary files → the static district maps under `apps/civitics/public/maps/<year>/` (annual, after `data:districts`; local clone only; see "District maps — the bake" below) | Free |
| `data:openstates` | OpenStates → state legislators | Free |
| `data:governors` | Wikidata → who holds each state's governorship; dry until switched on (FIX-1551; see "Who is a state's governor" below) | Free |
| `data:courts` | CourtListener → federal judges' names, and court opinions | Free |
| `data:federal-judges` | Federal Judicial Center → which federal judges serve, on which court, since when; dry until switched on (cc-507; see "Which federal judges serve" below) | Free |
| `data:council-membership` | Seattle's, San Francisco's and Austin's own office records → who sits on the council, since when, under which title; dry until switched on (cc-508; see "Who sits on a city's council" below) | Free |
| `data:legistar-bills` | Seattle's and Austin's bills, meetings and council votes, since each city's cursor; `-- --states` reads again what each clerk says of every bill; weekly in the nightly, and on since 2027-01-02 (FIX-1587, FIX-1588; see "The cities' bills" below) | Free |
| `data:state-campaign:il` | Illinois State Board of Elections → what our Illinois legislators and governor raised for state office, and from whom; dry until switched on (FIX-1563; see "State campaign money, Illinois" below) | Free |
| `data:tag-rules` | Rule-based entity tagging (urgency, sector, etc.) | Free |
| `data:ai-summaries` | AI plain-language summaries via Claude Haiku | ~$0.035/run |
| `data:tag-ai` | AI-based topic/issue classification | ~$0.60/run |
| `data:nightly` | Full nightly sync (runs all, in order) | ~$0.60/run |

**`data:tag-rules` writes only the rows that changed (FIX-1517, cc-423).**
Each of its three taggers (proposals, financial-entity industry, officials)
computes its whole fresh set, then writes it in one transaction:

1. It stages the set's keys in `pg_temp.tag_rules_fresh`.
2. It deletes the rows in its scope that the set no longer holds, matched on
   `(entity_type, entity_id, tag, tag_category)` and `generated_by`. The scopes
   are the old clears' predicates (`PROPOSAL_RULE_SCOPE`, `OFFICIAL_RULE_SCOPE`,
   `FE_INDUSTRY_SCOPE` in `packages/data/src/pipelines/tags/rules.ts`;
   `clear_financial_entity_rule_tags` stays in the database with no caller).
3. It upserts with unchanged rows skipped. An unchanged row keeps its `id` and
   `created_at`, so `created_at` is a rule row's first write, not last night.
4. It counts what it did.

The `tag_rules` row keeps `rows_inserted` as rows processed, and the
`kept_<tagger>` / `kept_total` keys. `metadata` gains the same four per tagger
and in total: `deleted_stale_*`, `written_inserted_*`, `written_updated_*` and
`unchanged_*`. For each tagger, `written_inserted + written_updated +
unchanged + kept` equals rows processed.

On the clone an unchanged set writes 0 rows where the clear deleted and
re-inserted 101,740. The proof is `docs/audits/2026-12-15-tag-rules-diff-write.md`.
A sitting member's tenure tag still updates every night, because its
`metadata.through` is the run's day.

To go back, revert `421eb6d9`, `a41c2e3c` and `b4d744a4` (newest first). The
old path is authoritative: the next nightly clears each scope and inserts
everything again.

The pipelines' own cost-gated runs are the only AI drain path. The hand-run `enrichment_queue` drain (the `drain-worker` subagent and `data:drain:claim`) was retired by cc-249 (context-haircut s4c); its runbook is history in `docs/archive/claude-md-root-2026-10-23.md`.

### Running Pipelines

```powershell
# Run a single pipeline
pnpm --filter @civitics/data data:fec-bulk

# Dry run (estimate cost, no writes)
pnpm --filter @civitics/data data:ai-summaries -- --dry-run

# Full nightly (orchestrator handles ordering + derives entity_connections)
pnpm --filter @civitics/data data:nightly
```

### Safe Run Order

Source pipelines run first, then the `ec-crawl` registry unit derives edges (`docs/cc/projects/dispatcher.md`; it replaced the nightly's `rebuild_entity_connections()` call). The nightly orchestrator and the dispatcher handle this — only re-create the order manually for one-off ad-hoc runs:

```
1. data:congress           (heaviest — 227k vote records)
2. data:fec-bulk           (PAC contributions, ~200MB streamed)
3. data:usaspending-bulk   (contract/grant awards; on prod it is dispatch-only / a supervised :prod run — FIX-1291)
4. data:regulations        (proposals + comment periods)
5. the ec-crawl unit             (dispatched; see "Entity Connections Derivation" in packages/data/CLAUDE.md)
6. data:tag-rules          (lightweight, no API cost)
7. data:ai-summaries       (costs money — run after other pipelines complete)
8. data:tag-ai             (costs money — run last)
```

**Most federal award amounts are one payment, not the total, and the pages say so** (FIX-1560, cc-498): the words and their one switch, `AWARD_AMOUNTS_PARTIAL`, are in `packages/graph/src/components/PartialAwardsNote.tsx`; set it to `false` and deploy the day the load that stores each award's total (FIX-1298) is done on prod.

### What turns with the calendar

Every value in the tree that changes on a date. "Turns itself: no" means a
person edits a line or runs a script. The Congress rows are read in full in
`docs/audits/2026-12-25-congress-turn.md`.

| value | turns on | what reads it | turns itself? | FIX |
|---|---|---|---|---|
| the Congress the nightly reads (`listedCongresses`, `congress/congress-clock.ts`) | 17:00Z on 3 January of an odd year; the one before is read too for 60 days | the bills lists, the House and Senate walks, the short-roll refusal, the re-read walker's Senate scope | yes (§The turn of a Congress) | FIX-1552 |
| the Senate session's close (`sessionEnded`, the same file) | 17:00Z on 3 January after the session's year | the nightly's Senate walk | yes | FIX-1552 |
| the Congresses the hand-run scripts take: the backfill's list from the 117th on (`votes-backfill.ts`), the `--cross-check` roster (`promote-former-members.ts`) | 17:00Z on 3 January of an odd year | those scripts | yes | FIX-1552 |
| agency-leadership's Congress (`congressOn`) | 3 January of an odd year; the one before is read too for 60 days | the weekly nominations read | yes | FIX-1531 |
| the app's Congress (`congressOf`, `currentCongress`; SQL `official_votes_page`) | 3 January of an odd year, 00:00Z | the Votes and Bills tabs | yes | FIX-1482, FIX-1512 |
| the members' list (`/member?currentMember=true`) | the night Congress.gov changes it; no fixed date | the nightly's officials step and its former-member flip | yes | FIX-409 |
| a new member's merge with their candidate row (`promote-candidates.ts`) | from the night the members' list changes, at most 25 a night | the donations on a member's page, search | yes when the congress-legislators dataset lists the candidate row's FEC id. **A pair found by name alone waits**, for the dataset or for a line (§New members' merges) | FIX-1556 |
| a House term's end (`officials.term_end`) | 3 January of an odd year | the Term line, Years in office, the tenure tag | yes, the night after the congress-legislators feed lists the new term. Until then a sitting member's record reads as ended | FIX-1487 |
| an official's claimed access (`entity_grants.expires_at`) | the term end stored when the claim was approved | every page behind the grant | it ends by itself; a re-elected member is granted again by hand | FIX-558, FIX-559 |
| the FEC cycle lists (`nightlyFecCycles`) | the next cycle joins when its four files are published, in an odd year | the nightly's FEC stage | yes | FIX-1532, FIX-1536 |
| the latest-gift rule (`FEC_LATEST_DATE_RULE`) | the drop of Sunday 2027-01-10 | the FEC loader | no: a later prompt sets it | FIX-1535 |
| the IRS 990 tax years (this year less 3, 2 and 1) | 1 January | the weekly `irs990` run | yes | none |
| the EDGAR quarter | 1 January, April, July, October | the daily 13D/G scan | yes | FIX-1410 |
| the USAspending fiscal year (`currentFy`) | 1 October | the USAspending bulk run | yes; it reads the year before until the new archive is published | FIX-1268 |
| the burn-rate layer's month | the 1st of each month | the daily cost check | yes: each reading gets its month from the clock (§Cost detection, "Across a month boundary") | FIX-1494 |
| the drawn maps' district lines (`lines-2026.ts`) | 17:00Z on 2027-01-03: nine states' files and the nation's turn to the 120th's, and Michigan's Senate and counties to its new Senate lines | `/districts`, a district's page, the Desk | yes, by the browser's clock | FIX-1568, FIX-1572 |
| the stored district lines: `jurisdictions`' shapes, `tiger_year` and `cd_session` | when a Congress elected on new lines convenes: next, the morning of 2027-01-03 | an address check, the street map, the graph's map | **no: loaded by hand** (§The 120th Congress's district lines). The year, the layer and the property are one row of `CONGRESS_LINES` (`districts-tiger/congress-lines.ts`) | FIX-1568 |
| one state chamber's stored lines: its shapes, `tiger_year` and `legislative_session_year` | when members elected on new lines take their seats: next, Michigan's Senate, the same morning | an address check, the street map | **no: loaded by hand** (§A state chamber's new lines) | FIX-1572 |
| the annual districts load and the yearly bake: `TIGER_YEAR`, `ANNUAL_CONGRESS`, `MAP_YEAR` | when someone moves them to a new Census year | every state's legislative and congressional lines | **no**. While `ANNUAL_CONGRESS` is 119, the annual load skips its congressional pass once any row is on a later Congress's lines; while `TIGER_YEAR` is 2024, it skips each state chamber that is on a later year's, and its log names it. **Before `TIGER_YEAR` moves to 2026, read Mississippi in §A state chamber's new lines** | FIX-1572 |
| the election dates (`elections/calendar.ts`) | after each election | `next_election_date`, weekly | yes, until the lists run out in 2032 | FIX-022 |
| the governors (`governors/rule.ts`), by the start and end Wikidata's office gives | inauguration days: 20 between 1 and 19 January 2027 | the nightly's governors' pass | yes once its switch is on; it is off, so nothing is stored | FIX-1551 |
| the federal judges (`federal-judges/rule.ts`), by the commission, senior and termination dates of the Judicial Center's file | any week | the weekly federal judges' pass | yes once its switch is on | FIX-1566 |
| the President and Vice President (`executive/seed.ts`) | 20 January 2029 | the nightly's executive seed | no | FIX-321 |
| the State of Franklin's open comment periods (`seed/franklin/index.ts`) | 2026-12-31 | the demo's five open proposals | no: a new date and a re-seed | none |

**Read this table each December**, and add to it any value a change makes
depend on a date.

### District maps — the bake (cc-410)

The district pictures are static files committed under
`apps/civitics/public/maps/<year>/`, baked from the Census cartographic
boundary files (GENZ<year>, the national 500k shapefiles: state, county,
cd119, sldu, sldl) and joined to `jurisdictions` by `census_geoid` + chamber,
or by postal code for the state-like rows. Plan: `docs/cc/projects/district-maps.md`.

**When:** once a year, after `data:districts` has loaded that year's TIGER
districts, and again whenever the clone is refreshed from prod before a page
starts reading new files. Never in `pnpm build`, the nightly or a workflow.

```bash
# .env.local must point at local Docker; the script refuses any other host
pnpm --filter @civitics/data data:maps:bake -- --dry-run       # the join report only, nothing written
pnpm --filter @civitics/data data:maps:bake                    # download the five files, bake everything
pnpm --filter @civitics/data data:maps:bake -- --no-download   # reuse the copies in %TEMP%\civitics-district-maps\<year>
pnpm --filter @civitics/data data:maps:bake -- --only counties --state wa   # one layer, one state
```

Other flags: `--year`, `--out <dir>`, `--ladder` (print every simplify weight
per file), `--allow-remote` (never needed). A full run takes about six
minutes; most of it is each county's districts, one PostGIS statement per
state (`scripts/district-maps-read-county-districts.sql`; Texas is the
slowest, ~27 s on the clone).

**What the report means.** Per layer it prints shapes in the file, shapes
joined, **shapes with no row** (each named) and **rows with no shape** (each
named). Expected and harmless: the territories' delegate districts, DC's
wards, Puerto Rico's legislature, the `ZZZ` "not defined" areas, New
Hampshire's 39 derived floterials (listed in `nh-sldl.json`, not drawn) and
the synthetic State of Franklin. A layer where under 99 % of our keyed rows
find a shape, or where a key matches two rows, is stopped and none of its
files are written. It also prints the names that differ from the Census
file's (the files carry ours), the labels that differ from the file's own
district `NAME`, the id digests, and the files' sizes. Two runs on the same
inputs write byte-identical files; `git diff --stat` on the directory after a
re-run should be empty unless the clone or the source changed.

**The names in the files are ours.** Each shape's `n` and each
`us-places.json` row is `jurisdictions.name`, not the Census file's, so a
repair of a stored name shows in the files only after a re-bake on the
repaired clone: `data:maps:bake -- --no-download`. The diff is the files that
hold those names (`us-places.json` and the state's `<st>-counties.json` or
district file) and `manifest.json` (`names_differing_from_census` and those
files' bytes). The five digests do not move: they are ids and GEOIDs. cc-413
did this for FIX-1510's 17 counties
(`supabase/migrations/20261215003000_fix1510_county_names_utf8.sql`, held until
cc-421, on the clone); the report now lists two name differences, MP and VI, whose
rows carry the short form. On prod the 17 names and their 17 short names are
right since cc-421's push, 2026-12-15 05:17:38Z (the same migration, which
carries both columns); the search index (`entity_search_index`) takes them at
its first daily rebuild after that instant (cc-425 read all 17 index rows
right, rebuilt at 2026-12-15 06:03:13Z). New Mexico's and Puerto Rico's county
lists are `jurisdiction_page_cache`, right since cc-432 refreshed it on
2026-12-18 and the daily's since cc-504 (FIX-1520). The before and the after are
`scripts/fix1510-read-county-names.sql`; the revert is
`scripts/fix1510-revert-county-names-utf8.sql`, on Craig's word only.

**What the files hold.** Screen coordinates, never a longitude or latitude:
`us-states.json` and `us-cd.json` in geoAlbersUsa at 975 × 610 (no
territories: geoAlbersUsa has no place for them), every per-state file in one
conic equal-area per state at 960 × 600, simplified so a border moves by
about a unit at that size. A state is fitted on its whole outline unless
that would draw it at under 0.8 of the scale its main parts get (the parts
holding 99.9 % of its area); only Hawaii qualifies, framed on its eight main
islands with the Northwestern Hawaiian Islands clipped at the canvas edge.
`manifest.json` records each state's frame and each file's simplify weight
and measured shift. They are a picture: a spatial question
(which district holds a point, which districts a county touches) is
PostGIS's. Each shape's `id` is a `jurisdictions.id` **from the clone, which
is prod's as of its restore**. Before a page reads the files on prod, run the
digest on prod and compare it with `manifest.json`'s `digests`:

```bash
node scripts/db-query.mjs --prod --file scripts/district-maps-read-id-digest.sql
```

A digest that differs means prod's ids or GEOIDs moved since the clone: clone
again and re-bake before shipping.

### The 120th Congress's district lines (cc-506, FIX-1568)

Nine states elected their 120th delegation on new lines: AL, CA, FL, LA, NC,
OH, TN, TX, UT, 173 districts. The Census's block files say 145 of the 173 lost
or gained a block, and no district of any other state did. Missouri passed a map
and does not use it. The reads and the rehearsal:
`docs/audits/2026-12-26-120th-district-lines.md`.

**Two halves, turned two ways.** The drawn maps turn by themselves at 17:00Z on
2027-01-03. The stored shapes, which place an address, are loaded by hand that
morning. In between, a map and an address check can differ.

**The loader** (`packages/data/src/pipelines/districts-tiger/lines-load.ts`; on
prod, `src/scripts/district-lines-prod.ts`, which takes the session's claim)
writes a district's shape, its centroid, `tiger_year` and `cd_session`, on the
same row. It is dry unless told `--apply`. An id, a name, a short name, a state
or a `district_id` that would change is refused, and so is the other Congress's
file.

```bash
pnpm --filter @civitics/data data:districts -- --congress 120 --states al,ca,fl,la,nc,oh,tn,tx,ut --plan <tsv>           # the plan; no row written
pnpm --filter @civitics/data data:districts -- --congress 120 --states al,ca,fl,la,nc,oh,tn,tx,ut --plan <tsv> --apply   # the load
pnpm --filter @civitics/data data:districts -- --congress 120 --states al,ca,fl,la,nc,oh,tn,tx,ut --plan <tsv> --check   # which lines the rows hold
```

The plan names every row with the md5 of the shape it holds and of the one it
gets, both areas, and the share of its old area it keeps. The apply writes only
what the plan lists. So the plans built and rehearsed on the clone are the ones
prod takes: if prod's rows or the Census's files are not the same bytes, it
refuses and names them.

**The morning of Sunday 2027-01-03.** From the PRIMARY's `packages/data`, once
17:00Z (9:00 AM Pacific) has passed. About ten minutes at the keyboard. On the
clone the load took 7 to 12 s to send the shapes and 7 to 18 s to write them; the
sending is 37 MB over the home line, so it is the part that varies.

1. `git pull --ff-only` in the primary checkout: the plans must be committed and
   unedited, or the apply refuses.
2. Which lines prod holds. It writes nothing. Expect `0 on the 120th's lines,
   173 on the plan's old ones, 0 on neither`. Anything "on neither": stop.
   ```bash
   pnpm run data:districts:lines:prod -- --congress 120 --states al,ca,fl,la,nc,oh,tn,tx,ut --plan ../../docs/audits/2026-12-26-district-lines-120-plan.tsv --check
   ```
3. The load, behind the gate. One transaction, then a vacuum of `jurisdictions`.
   Expect `loaded: 173 rows, one transaction`. A refusal has written nothing.
   ```bash
   pnpm run session:wait-for-gate:prod --expected-minutes 5 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "the 120th district lines" --then "pnpm run data:districts:lines:prod -- --congress 120 --states al,ca,fl,la,nc,oh,tn,tx,ut --plan ../../docs/audits/2026-12-26-district-lines-120-plan.tsv --apply"
   ```
4. Step 2 again. Expect `173 on the 120th's lines, 0 on the plan's old ones`.
5. Michigan's Senate: the check, the load, the check (§A state chamber's new
   lines has the three commands and what each prints). 38 rows; a few seconds.
6. Two addresses. Expect Texas 10 (it was 37) and Louisiana 2 (it was 6):
   ```bash
   node ../../scripts/db-query.mjs --prod "SELECT name FROM jurisdictions_containing_point(-97.7404, 30.2747) WHERE name LIKE '%Congressional%' UNION ALL SELECT name FROM jurisdictions_containing_point(-91.1874, 30.4571) WHERE name LIKE '%Congressional%'"
   ```
7. The site: `/districts?state=tx` draws the new lines, and a district's street
   map agrees with its drawing (that answer is held at the edge for 5 minutes,
   and served stale for up to 10 more).
8. How many verified people were placed on the old lines:
   `node ../../scripts/db-query.mjs --prod --file ../../scripts/fix1568-count-placed-constituents.sql`.

**The way back** is step 3 with `--congress 119` and
`--plan ../../docs/audits/2026-12-26-district-lines-119-way-back-plan.tsv`. It
puts back every shape byte for byte (rehearsed three times on the clone). It moves the
stored shapes only; the drawn maps turn back with a deploy.

**Who is already placed.** A verified constituent's grant names a district row,
and loading lines moves nobody. In the nine states that person goes on being
shown their old number, with the 120th's member for it, on the Desk and in the
graph, until they verify an address again (which ends the grants it does not
match) or the grant lapses, two years after the check. Marks on past comments
are stamped at writing and do not change.

**The drawn maps.** `data:maps:bake -- --lines 120` writes
`public/maps/2026/`: `us-cd.json`, the nine states' `<st>.json` and
`<st>-counties.json`, and a manifest. It needs the clone loaded with the 120th.
The Census had no cartographic file for the 120th on 2026-12-26, so the TIGER
shapes are cut to each state's 2024 outline. `mapUrl(file, atMs)` picks the
folder; a page view keeps the instant it first asked at (`map-data.ts`), so one
page never mixes two folders.

### A state chamber's new lines (cc-510, FIX-1572)

**Michigan's Senate, the morning of 2027-01-03, with Congress's.** 14 of its 38
districts moved: 1 to 11, 13, 23 and 24. The map was first used on 2026-11-03,
and its members' terms begin at noon on January 1. The drawn maps turn by
themselves with the 120th's. The stored shapes are step 5 of that morning's
list, from the PRIMARY's `packages/data`:

1. Which lines prod holds. It writes nothing. Expect `0 on TIGER 2026's state
   senate lines, 38 on the plan's old ones, 0 on neither`. Anything "on
   neither": stop.
   ```bash
   pnpm run data:districts:lines:prod -- --chamber upper --states mi --plan ../../docs/audits/2026-12-27-district-lines-mi-senate-2026-plan.tsv --check
   ```
2. The load, behind the gate. Expect `staged: 38 shapes (1 MB), each the
   plan's`, then `loaded: 38 rows, one transaction`, then `vacuumed`. On the
   clone the whole command took 6 s. A refusal has written nothing.
   ```bash
   pnpm run session:wait-for-gate:prod --expected-minutes 2 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "the Michigan Senate's district lines" --then "pnpm run data:districts:lines:prod -- --chamber upper --states mi --plan ../../docs/audits/2026-12-27-district-lines-mi-senate-2026-plan.tsv --apply"
   ```
3. Step 1 again. Expect `38 on TIGER 2026's state senate lines, 0 on the plan's
   old ones, 0 on neither`.
4. Two addresses: the Detroit Public Library and Warren's city hall. Expect
   Senate 1 (it was 3) and Senate 10 (it was 3):
   ```bash
   node ../../scripts/db-query.mjs --prod "SELECT name FROM jurisdictions_containing_point(-83.0666, 42.3586) WHERE name LIKE '%Senate%' UNION ALL SELECT name FROM jurisdictions_containing_point(-83.0280, 42.4930) WHERE name LIKE '%Senate%'"
   ```
5. `/districts?state=mi&layer=sldu` draws the new lines.

**The way back** is step 2 with `--year 2024` added and
`--plan ../../docs/audits/2026-12-27-district-lines-mi-senate-2024-way-back-plan.tsv`.
It puts back every shape byte for byte. The drawn maps turn back with a deploy.

**The loader** is the 120th's, with `--chamber upper|lower` in place of
`--congress`. It reads TIGER 2026's `sldu` or `sldl`; `--year 2024` is the way
back. `SLDUST` names a district in every year's file, so the year is checked on
the file's own `LSY`. A plan is refused for another chamber, year or state.

**Mississippi's two chambers are NOT loaded, and must not be from TIGER 2026.**
The Census's 2026 files hold the lines a federal court ordered in 2025. The
Supreme Court vacated that judgment on 2026-05-18, and the Secretary of State's
office had the counties put the 2022 lines back, the last of them by 2026-12-31.
Our rows are TIGER 2024's, which hold the 2022 lines. The Legislature passed new
maps in December 2026 for the 2027 elections; no Census file holds those yet.
The sources: `docs/audits/2026-12-26-120th-district-lines.md` §7.

**The maps** are baked with Congress's: load the 120th's plan and the chamber's
on the clone, run `data:maps:bake -- --lines 120` once, and put both back.

### District maps — the /districts page (cc-411)

`/districts` (`apps/civitics/app/districts/page.tsx`) draws the baked files
and names who holds each seat. The homepage's "Find your representatives"
opens it (FIX-1514). cc-405's B7 read prod's five digests equal to the
manifest's before the page shipped.

- **The page is static** (the build marks it `○`): no cookie, no database
  read, no `searchParams`. `districts` is in `next.config`'s `publicPages`, so
  the document is held at Vercel's edge for everyone. Its server render is a
  title, a paragraph, the client explorer (`app/districts/components/`) and
  the 56 places as links (`/districts?state=wa`), which is the page with
  script off. The view lives in the URL (`?state=wa&layer=sldu&d=53026&county=53035`),
  written with `history.replaceState` and read once after mount; the server
  never reads it.
- **What it fetches, and when.** Before any click: `us-states.json` and the
  six small place files (`dc`, `as`, `gu`, `mp`, `pr`, `vi.json`), about
  37 KB gzipped. Opening a state: `<st>.json` (outline + congressional).
  A tab's file (`<st>-sldu`, `-sldl`, `-counties.json`) loads on the tab's
  first use. `us-places.json` (22 KB gzipped) loads on the search box's first
  focus. A county search loads `<st>-counties.json`, plus the state's senate
  and house files for the county panel's district labels. A deep link loads
  only the files its view needs. `manifest.json` is never fetched: which tabs
  a place has is the committed `src/lib/district-maps/layers-2024.ts`, whose
  test fails when it differs from the manifest. A re-bake that adds or drops
  a layer moves that file in the same commit; the year is `MAP_YEAR` there. From
  2027-01-03 17:00Z the files `lines-2026.ts` lists come from `maps/2026/`.
- **Who holds it:** `GET /api/districts/holders?id=<jurisdiction uuid>`,
  `createPublicClient`, no cookie. A congressional district is the state's
  sitting Representative for its number (`readSittingMembersOfState` +
  `pickRepresentatives`). An at-large seat or a delegate's district has no
  number, so it is the state's only Representative. A legislative district is
  the active officials whose `metadata->>district_jurisdiction_id` is the id.
  A state is its sitting Senators; DC or a territory is its delegate; a county
  holds nobody. The plan per row is `src/lib/district-maps/holders.ts` and its
  reads are `readHolders` (`read-holders.ts`), which the district page calls
  too. The GET 200 carries `CDN-Cache-Control: public, s-maxage=300,
  stale-while-revalidate=600`; a 400 (malformed id), 404 (no row) or 500
  carries none. `noStore()` keeps Next's Data Cache out (FIX-1214's mechanism).
- **The files' cache:** `next.config` stamps `/maps/:path*` with
  `cdnHot(86400, 604800)` and `Cache-Control: public, max-age=3600`. The
  security catch-all still applies. A re-bake is seen within a day. Middleware
  does not run on `/maps/` (its matcher skips it), so a signed-in visitor's
  map file costs no Supabase `getUser`.
- **A search narrows; it never decides.** Picking a county opens its state,
  outlines the county, lights the districts in its baked `d` list for the
  current layer and dims the rest. Nothing is selected. Only a click, the
  list, or a district picked by its own name from the box selects one. The
  page never says which district is the viewer's. Saving a pick is the Desk's
  (below).

### District maps — the district page and the Desk (cc-455, FIX-1528)

**A district has one page, `/districts/<id>`** (cc-465, FIX-1538). It is a
`jurisdictions` row like a state or a county, so its id also fits
`/jurisdictions/<id>`; that address answers 308 to the district page, comment
anchor kept. The other way round, `/districts/<id>` of a state, a county or a
city answers 307 to `/jurisdictions/<id>`, by one read made only after the
district read found nothing, and an id nothing has is a 404.

- **Both decisions are in the segment's `layout.tsx`, not its page.** Each
  route has a `loading.tsx`, which puts the page inside a Suspense boundary: a
  redirect or a `notFound()` thrown there is answered 200 (an unknown id under
  `/jurisdictions/` still is). The layout is outside it. Layout and page share
  one read a request (`load.ts`, React `cache`), so no other jurisdiction pays
  for the check.
- **Read a redirect's `Location` on a first request.** Next 14.2 keeps a cached
  render's status and not its `Location`, so under `next start` the second
  request for one address is a 308 that names nowhere (a browser with scripts
  still arrives: the client carries the redirect out). Vercel's functions run
  Next in minimal mode, which never replays that entry: every answer carries
  `Location` (three in a row, this build run in minimal mode, cc-465), and
  Vercel's cache holds the whole response.
- **A read that did not complete decides nothing.** `load.ts` records it as
  degraded and that render is not kept (a 500, `no-store`), neither as a
  redirect nor as a 404.
- **A link to a jurisdiction is made by `jurisdictionHref({ id, type })`**
  (`src/lib/jurisdiction-href.ts`) wherever the row's type is in hand: the
  index's cards, a state's own list, the nav search, the search explorer's
  places, `api/search/entity` and the Desk's granted rows
  (`userJurisdictionHref` is the same function). A link that holds only an id
  writes `/jurisdictions/<id>` and the redirect catches it.
- **Ways to the map:** the nav's Government menu ("Districts"), the
  jurisdictions index's header, and "Districts and counties on the map" on a
  state's, DC's, a territory's and a county's page (`jurisdictionMapHref`,
  `src/lib/district-maps/map-link.ts`: a county opens its state's Counties
  layer with itself selected, its state read from its GEOID's first two
  digits). A place the bake did not draw has no link.

**`/districts/[id]` draws its outline first.** ISR 300 s; the render makes
three small reads (the row, its parent's name, who holds it) and no geometry
read.

- **Who it lists:** what `readHolders` names, the reader behind
  `GET /api/districts/holders`, so the page and the panel on `/districts` name
  the same people (cc-458, FIX-1530). A congressional member is found by state
  and number, never by `metadata.district_jurisdiction_id`: that key is missing
  at 82 of 436 congressional districts on the clone (2026-12-23), DC and
  Arizona 3 among them. Legislators are read by the key. With nobody on record
  a congressional page says "No sitting member is on record for this seat."
  (4 seats on the clone: CA-14, FL-20, GA-13, TX-23). A read that fails or
  passes 3 s is a degraded render (`readHoldersForRender`): that render is not
  cached, and it is never shown as an empty list.
- **Its header** (`district-words.ts`): a congressional number has no leading
  zero ("District 6"), `00` reads "At-large" and `98` "Delegate". A legislative
  number is as stored ("District 026"). A legislator's card prints the stored
  `district_name` with "District" once; a congressional card has no district
  line. The header also holds the view count (`PageViewTracker`) and the
  Follow button (`DistrictFollow`, an `import()` made once the page is up),
  both keyed `jurisdiction` + the district's id as on its old `/jurisdictions`
  page, so earlier follows and views still count (cc-472).

- **What it fetches, and when.** On a view: the one baked file for its chamber
  (`congressional` → `<st>.json`, `upper` → `<st>-sldu.json`, `lower` →
  `<st>-sldl.json`), and the shape in it whose `id` is the row's
  (`src/lib/district-maps/jurisdiction-shape.ts`). `DistrictOutline` draws the
  layer with that shape filled, in a frame three times the shape's size
  (`frame.ts`: kept inside 960 × 600, never under 60 units wide), and the
  whole state small beside it. A click on a neighbour opens its page.
- **"Show street map"** is the only thing that loads Mapbox. The press imports
  `SingleDistrictMap` (mapbox-gl, about 450 kB) and reads
  `GET /api/districts?id=<uuid>`. So `service_usage`'s `mapbox` / `map_load`
  self-count is presses from this deploy on, and was page views before it.
- **`GET /api/districts?id=`** is one district by `query_districts(p_id, 0.0005,
  1)`, through `createPublicClient`, and reads no other parameter. The 200
  carries the holders route's edge policy (`s-maxage=300`); a 400 (malformed
  id), 404 (no boundary) or 500 carries none. `noStore()` keeps Next's Data
  Cache out. The other parameters keep their cookie client and their own
  `Cache-Control`.
- **Under the representatives: your status, the questions and the comments**
  (cc-465, `DistrictCommunity`), the sections its `/jurisdictions` twin showed,
  keyed as they were (`jurisdiction` + the district's id), so no stored row
  moved. Their code is an `import()` made once the page is up, so it is not in
  the page's First Load JS; each section then reads its own rows.
- **A district no file draws** (New Hampshire's 39 `derived` floterials) shows
  its state's outline and "This district is listed, not drawn." Its street map
  still draws the stored boundary.

**The Desk (`/desk`) has three states**, under "Verification & identity".

- **A user with live constituent grants:** `<st>.json` with their congressional
  district marked, and one row a granted jurisdiction, each with a picture of
  its shape (`DeskDistricts`). The senate, house and county files load after
  the first. A row whose shape is not in a file keeps its link and has no
  picture. The server passes the rows `readUserDistricts()` already gives.
- **A user with a saved pair and no grants:** the same map with the saved
  district marked, one line naming it ("WA-6"), and Change.
- **A user with neither:** the nation's map, then a state's congressional
  districts, on the map or from the list (`DistrictPicker`). A click on a
  district saves at once. A place with one congressional district or none (the
  six at-large states, DC, the territories) saves on the state's click, with no
  district. The view is component state, never the URL.

**The line under the user's name** follows a saved pick without a reload. The
page puts the stored pair in `HomePairProvider` and the picker hands each saved
pair to it (`HomePair.tsx`); nothing is fetched for it. A verified user's line
names their granted jurisdictions, as before.

**After Back it shows the pick too** (cc-465, FIX-1539). Leaving the Desk by a
client navigation and pressing Back brings back the copy of the page the
client router kept, with the props it was rendered with and no request for
`/desk`. So each save marks that copy: the page hands the provider one
`stored` object per render, and `stored-pair.ts` holds the pair that replaced
it, keyed by the object. A page rendered anew brings a new object and is never
covered by an old pick.

**A map pick is a preference, never a grant.** It is one
`PUT /api/profile/preferences` with `home_state` and `home_district`, the pair
the two dropdowns under "Pick from a list" save; a save from either moves the
other. It writes no grant, no coordinate and no jurisdiction id
(`picker-writes.test.ts` reads the module for that). Only an address
verification writes grants, and live grants win over the pair.

**"Yours" is teal** (`viz-2`), a `yours` set on `MapCanvas`: `accent` and
`civic-blue` are the party badges and amber is a search's. Selected wins over
yours, yours over lit and dim (`shape-status.ts`). `/districts` passes no
`yours`.

**The zoom buttons** sit over the drawing's top right corner from 640 px up,
and in a row under the drawing on a narrower screen (cc-458), on every
`MapCanvas`.

### The bill-details walker (FIX-1452)

`data:bill-details` (`packages/data/src/pipelines/congress/bill-details.ts`,
cc-327) fills a federal measure's sponsor (`bill_details.primary_sponsor_id`),
cosponsors (`proposal_cosponsors`), actions (`proposal_actions`), a real title
and an introduced date from congress.gov. A bounded, resumable unit: it takes
measures whose `congress_gov` ref has no `metadata.detail.fetched_at`, voted
measures first, and (cc-352) stamped measures whose unresolved member now
resolves (below). 3–4 requests a measure at ~800 ms each; each measure is
written in one transaction. Nominations (`119-PN-…`) are never selected.

**Re-read on resolution (cc-352).** A stamp names the members it could not
resolve: `detail.cosponsors_unresolved` (`{bioguide, name, why}`) and, when
`sponsor_outcome` is `unresolved_none` / `unresolved_many`, `detail.sponsor`.
A cosponsor row cannot be rebuilt from that (no date, no original flag), so a
member who gets an `officials` row later is taken by reading the measure again.

- **The rule.** A stamped measure is a re-read when the run's own resolver
  (`buildBioguideResolver`, the write path's) resolves one of those members to
  exactly one row. Not within 24 h of its `fetched_at`; never a `not_found`
  stamp. The SQL (`REREAD_CANDIDATES_SQL`) only narrows candidates on the
  stamp's keys; the rule (`rereadWhy`) runs over what it returns.
- **Three classes, in order:** unstamped voted measures; re-reads (voted
  first, then Congress descending, then the key); unstamped unvoted measures.
  `--only voted` takes the voted re-reads too; `--only rereads` takes the
  re-reads alone (also a `bill-details.yml` option).
- **The same read and write.** The same GETs and one transaction under the
  same rules: the sponsor only into a NULL column, a cosponsor row updated
  only if this walker wrote it, actions inserted or left, title and date by
  their own rules. Under the row lock it goes on only if `fetched_at` is still
  the value selected.
- **The stamp after a re-read** is rewritten whole, plus three keys:
  `first_fetched_at` (the first stamp's, kept across re-reads), `rereads` (a
  count) and `reread_why` (`["cosponsor"]`, `["sponsor"]` or both).
  `title_outcome` and `introduced_outcome` keep the first stamp's values, and
  a re-read's `same` sponsor outcome does not overwrite a `set` one. So the
  outcome counts below still say what the walker did to each row.
- **The run row counts re-reads apart:** `rereads_selected`, `rereads_done`,
  `rereads_remaining`, `rereads_sponsors_set`, `rereads_cosponsors_inserted`
  / `_updated`, `rereads_cosponsors_unresolved`, `rereads_actions_inserted`,
  `rereads_db_ms_total`. `selected`, `remaining`, `measures_stamped` and
  `db_ms_total` keep meaning the unstamped measures; `measures_failed` and
  `requests` count both. `rows_by_table` and `rows_inserted` / `_updated` are
  what the run wrote, both classes. `next_due_at` is set only by an `--only
  all` run whose two classes are both empty.
- **Its cost (B9).** The added statement on the clone (6,979 refs, 275
  stamped): 78 ms with 653 buffers read, 15 ms warm. It walks the same
  `congress_gov` proposal refs the unstamped selection does.
- **A re-read that fails** (a 404 on the detail included) keeps its stamp and
  is named in `failures`. Like an unstamped failure, it is tried again next run.

Count the re-reads waiting (save it to a file, then run it with `--file`):

```sql
WITH one AS (
  SELECT btrim(source_ids ->> 'congress_gov') AS bioguide
    FROM public.officials
   WHERE jsonb_typeof(source_ids -> 'congress_gov') = 'string' AND btrim(source_ids ->> 'congress_gov') <> ''
   GROUP BY 1 HAVING count(DISTINCT id) = 1
), st AS (
  SELECT x.external_id, x.metadata -> 'detail' AS d,
         EXISTS (SELECT 1 FROM public.votes v WHERE v.bill_proposal_id = x.entity_id) AS voted
    FROM public.external_source_refs x
   WHERE x.source = 'congress_gov' AND x.entity_type = 'proposal'
     AND x.external_id ~ '^[0-9]+-[A-Z]+-[0-9]+$'
     AND split_part(x.external_id, '-', 2) = ANY (ARRAY['HR','S','HRES','SRES','HJRES','SJRES','HCONRES','SCONRES'])
     AND (x.metadata -> 'detail' ->> 'fetched_at') IS NOT NULL
     AND (x.metadata -> 'detail' ->> 'not_found') IS DISTINCT FROM 'true'
     AND (COALESCE(x.metadata -> 'detail' -> 'cosponsors_unresolved', '[]'::jsonb) <> '[]'::jsonb
          OR x.metadata -> 'detail' ->> 'sponsor_outcome' IN ('unresolved_none', 'unresolved_many'))
), w AS (
  SELECT external_id, voted,
         EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d -> 'cosponsors_unresolved') = 'array'
                                                         THEN d -> 'cosponsors_unresolved' ELSE '[]'::jsonb END) u
                   JOIN one ON one.bioguide = btrim(u ->> 'bioguide')) AS by_cosponsor,
         (d ->> 'sponsor_outcome') IN ('unresolved_none', 'unresolved_many')
           AND EXISTS (SELECT 1 FROM one WHERE one.bioguide = btrim(d -> 'sponsor' ->> 'bioguide')) AS by_sponsor,
         (d ->> 'fetched_at')::timestamptz > now() - interval '24 hours' AS within_24h
    FROM st
)
SELECT now() AS read_at,
       count(*) FILTER (WHERE (by_cosponsor OR by_sponsor) AND NOT within_24h) AS rereads_waiting,
       count(*) FILTER (WHERE (by_cosponsor OR by_sponsor) AND NOT within_24h AND voted) AS rereads_waiting_voted,
       count(*) FILTER (WHERE (by_cosponsor OR by_sponsor) AND within_24h) AS rereads_within_24h,
       count(*) FILTER (WHERE by_cosponsor AND NOT within_24h) AS by_cosponsor,
       count(*) FILTER (WHERE by_sponsor AND NOT within_24h) AS by_sponsor,
       count(*) AS candidates
  FROM w;
```

`node scripts/db-query.mjs --prod --timeout 30s --file <that file>`. On the
clone (cc-352) it read 13 before the re-reads and 0 after, the same as the
walker's own `--dry-run --only rereads`.

**What the walker costs prod (FIX-1459).** Two 25-measure chunks from the
terminal, with `--only voted`:

| | cc-328 (2026-11-26 23:30–23:42Z) | cc-330 (2026-11-27 04:00:57–04:03:40Z) |
|---|---|---|
| first-vote read | `min()` subquery, a backward walk of `votes_voted_at` | `FIRST_VOTE_SQL` behind an `OFFSET 0` fence (`bdd69660`), read only when the placeholder rule consults it |
| database ms a measure | 21,948 (max 28,833) | **393** (max 3,703) |
| seconds a measure | 27.12 | 6.46 |
| the box | 63–75 % io for 11 minutes | flat |

- **The fence is load-bearing.** A bare `min(voted_at) … WHERE
  bill_proposal_id = $1` lets the planner answer it from `votes_voted_at`, a
  backward walk that read most of `votes`' 1.02 M rows, within ~1.2 s of the
  30 s `MEASURE_STATEMENT_TIMEOUT`. Behind the fence, prod plans `Aggregate →
  Index Scan using votes_bill`.
- **The floor from a terminal is ~230 ms a measure.** In cc-330's chunk the
  six measures that read the first vote took 274–400 ms. Of the 19 that did
  not, the first took 3,703 ms (one roll) and the other 18 took 225–270 ms.
- **The cold tail is accepted, not fixed.** Ten prod reads of the statement ran
  in 1.5–35 ms. The heaviest measure, read disk-cold, took **978 ms**: 118-HR-21,
  57 rolls, 18,408 rows, 1,281 heap pages at ~0.76 ms each.
  - Every form without an index reads all of a measure's heap rows, so the
    floor is the measure's pages, not the plan. That read is ~10 MB once,
    against the ~22 s at 70 % io it replaced.
  - So the guard is the run's own figures: `db_ms/measure` on its row, not a
    bar on the read.
  - `votes (bill_proposal_id, voted_at)` would make it index-only. It was not
    built: a class-S index on 1.02 M rows for one reader.

**The cosponsor edges.** `proposal_cosponsors` is the source of the `ec-crawl`
unit's cosponsor arm, `rebuild_entity_connections_cosponsors`. Each resolved,
non-withdrawn cosponsor becomes one `co_sponsorship` edge (`evidence_source
'cosponsorship'`, strength 0.7 original / 0.6). Craig accepted that edge family
on 2026-11-26; it is off by default in the graph UI.

- **The arm is a merge** since `20261126007000` (FIX-1456, on prod since
  2026-11-26 22:17:35Z; since 2026-12-22 02:21:33Z its md5 is `93655201…`,
  FIX-1458). It writes only the edges whose row changed, and since FIX-1458 it
  runs no `ANALYZE` of `entity_connections` (§The crawl's pace). Each call
  prints `[cosponsors] merge: deleted % / updated % / inserted % / untouched %`.
  `edges_upserted` stays the set's size, the crawl sensor's denominator.
- **When it runs:** the arm is fingerprinted on `count(*), max(created_at)` of
  `proposal_cosponsors`. A new crawl cycle starts at most every 360 min, so the
  first edges for new rows appear at the next cycle start.
- **A withdrawal is invisible to that fingerprint** (FIX-1457): the table has
  no `updated_at`.
- **Three days on prod (cc-348).** Five cycles ran the arm from 11-27 03:11Z
  to 11-30 20:47Z. Each unit's rows and seconds: 701 in 11.1 s, 11,514 in
  26.9 s, 27,587 in 29.7 s, 36,997 in 31.6 s and 46,894 in 32.2 s. None set a
  backoff. The rows are the set's size; the merge counts exist only in the
  NOTICE. At 02:51Z 12-01, 46,894 `co_sponsorship` edges equalled the
  non-withdrawn rows created before the last unit began. 2,768 newer rows
  wait for the next cycle. `ec-vacuum-analyze` armed once a day at
  14:33–14:37Z and reaped `succeeded: VACUUM` each time, in 13.9, 15.0, 8.8
  and 18.4 s.
- **Revert:** `scripts/fix1456-revert-ec-cosponsors-arm.sql` restores the
  delete-all + insert body, through the gate.
- **Unit by unit (cc-374, prod at 23:56Z 12-07; FIX-1456 recorded).** Read
  it: `scripts/fix1456-read-cosponsor-units.sql`, which reads each unit
  against the rows created before its own start.
  - Eight units ran the arm from 04:00Z 12-01, on six days. Each unit's rows
    equal the non-withdrawn rows created before it began, and none set a
    backoff. Four more cycles were gated.
  - The units, with wall time and rows: 10:59Z 12-01, 19.6 s, 51,329;
    01:19Z 12-02, 30.3 s, 58,430; 16:29Z 12-02, 46.7 s, 69,115; 07:17Z
    12-03, 50.7 s, 81,780; 21:51Z 12-03, 51.0 s, 95,929; 13:17Z 12-04,
    50.5 s, 102,022; 13:03Z 12-05, 31.7 s, 102,152; 07:35Z 12-06, 44.9 s,
    102,828.
  - At the read, the 102,828 `co_sponsorship` edges equal the non-withdrawn
    rows created before the newest unit. 165 rows since (the 21:25Z 12-07
    bill-details run's) wait for the next cycle. 48 rows are withdrawn, as at
    cc-363.

Run it:

```powershell
# local — the .env.local in force must point at Docker
pnpm --filter @civitics/data data:bill-details -- --dry-run --limit 5
pnpm --filter @civitics/data data:bill-details -- --apply --only voted --limit 10
pnpm --filter @civitics/data data:bill-details -- --dry-run --only rereads     # the re-reads alone (cc-352)
# prod from the terminal (the PRIMARY checkout's packages/data; leaves .env.local alone)
# — only under a manual hold while the dispatcher row is live (below)
pnpm exec tsx --env-file=../../.env.local.prod src/pipelines/congress/bill-details.ts --apply --allow-prod --only voted --limit 25
```

**The dispatcher row is live (FIX-1453).** `20261126008000`, pushed by cc-330
on 2026-11-27, is a mirror of crs-summaries (§The CRS walker as a dispatcher
unit): `stale_after 2 hours`, group `proposals`, `yield_to {nightly}`, budget
2,700 s. It arms `gha_dispatch_request_bill-details`, and
`/api/cron/gha-dispatch/bill-details-request` (every 5 min) fires
`bill-details.yml` with `only` "all" and `max_minutes` "15" and consumes it.

- **The dispatcher is the walker's only starter.** A hand run, from a runner
  or the terminal, shares the group and the key with a dispatched one. Start
  one only under a manual hold.
- **The pace:** 15 minutes when 2 hours stale, about ten runs a day. `only`
  "all" takes the voted measures first, then the rest. An empty selection
  reports `metadata.next_due_at` now + 12 h, and the row rests on it.
- **Any run's row is the clock, a terminal run's too.** The row first came due
  2 h after cc-330's terminal chunk ended (04:03:40Z), not at the push
  (04:44:59Z). So a hand run restarts the 2 h clock.
- **The first dispatched run** (2026-11-27, GHA `45949645788`):
  - armed 06:05:00Z; the request consumed 06:05:32Z;
  - row `b83cca73` `partial` (stop `max_minutes`) 06:05:58–06:21:03Z;
  - reaped `succeeded: GHA` 06:23:00Z.
  - **132 voted measures** stamped, 490 requests, 6.85 s a measure.
  - **113 ms of database time a measure** (median 50, p90 122). From a
    runner that is below the terminal's ~230 ms floor.
  - The max, 5,381 ms on 119-SRES-817 (2 rolls), ran inside
    `refresh-derived-mvs-daily` (06:01–06:09Z), which also held the one io
    sample over 50 %.
- **Stop it:** `scripts/fix1453-revert-bill-details-row.sql` through the gate,
  from the PRIMARY:
  `node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1453-revert-bill-details-row.sql`.
  With no row the poll reads no request and fires nothing. `pause` stops
  everything. A run in flight stops between measures on a claimed session, or
  by `gh run cancel`.

Read it:

```powershell
node scripts/db-query.mjs --prod --timeout 15s "SELECT ticked_at, decision, reason, unit_ms FROM public.dispatch_log WHERE job = 'bill-details' ORDER BY id DESC LIMIT 6"
node scripts/db-query.mjs --prod --timeout 15s "SELECT status, started_at, completed_at, rows_inserted, rows_updated, rows_failed, metadata->>'stop' AS stop, metadata->>'measures_stamped' AS stamped, metadata->>'remaining' AS remaining, round((metadata->>'db_ms_total')::numeric / nullif((metadata->>'measures_stamped')::int, 0)) AS db_ms_a_measure, metadata->>'db_ms_max' AS db_ms_max, metadata->>'rereads_selected' AS rr_sel, metadata->>'rereads_done' AS rr_done, metadata->>'rereads_cosponsors_inserted' AS rr_cos, metadata->>'rereads_sponsors_set' AS rr_sp FROM public.data_sync_log WHERE pipeline = 'congress_bill_details' ORDER BY started_at DESC LIMIT 3"
gh run list --workflow bill-details.yml -L 3
```

The records' read files (cc-353), each one statement, run with
`node scripts/db-query.mjs --prod --timeout 30s --file <file>` from the primary:

- `scripts/fix1452-read-rereads-waiting.sql`: the re-reads-waiting statement
  above, verbatim.
- `scripts/fix1452-read-runs.sql`: every `congress_bill_details` row since an
  instant, with the re-read keys, and the dispatcher's rows naming
  bill-details.
- `scripts/fix1452-read-fill.sql`: cc-348's b5, plus the measures still short,
  split by whether a re-read is owed them, and the members who keep them
  short.

`partial` with stop `limit`, `max_minutes`, `held` or `api_errors` is a stop on
purpose, and the next run continues where it left off. `skipped` means the run met
a held session before its first measure. `failed` is a database error (stop
`db_error`). The run prints one summary line (measures, requests, rows per
table, unresolved, fills kept because the stored value differs, `db_ms/measure`).
A measure's own facts are in `external_source_refs.metadata->'detail'`: the
source's sponsor and cosponsor counts, the unresolved cosponsors, and each fill's
outcome.

Stop it: between measures it stops by itself on `--max-minutes`, on three
consecutive 429/5xx answers, and when a supervised session holds the box
(`prod_session_state()`'s `defer`), so claiming the session is the clean stop.
`gh run cancel <id>` is also safe: the open measure's transaction rolls back,
and the workflow's mark-killed step closes the row.

**Receipts (cc-348, prod at 02:50Z 12-01).**

- **The voted measures are filled.** All 1,566 voted measures of cc-327's
  read 5 are stamped: 0 named as failed, 0 never asked. The last was stamped
  at 05:33:03Z 11-28.
- **The fill:** 5,531 of 9,800 congress_gov proposal refs are stamped, with 0
  `not_found`.
  - By Congress: 117th 583 of 759, 118th 461 of 640, 119th 4,487 of 7,652.
  - At 02:16Z 12-01, 3,517 measures were left. That is about 2½ days at the
    last three days' rate.
- **What the stamped measures hold:**
  - Sponsors: 5,255 set, 276 unresolved.
  - Cosponsors: 49,662 non-withdrawn rows (and 32 withdrawn) against the
    source's 57,214. Per measure, 4,792 are equal, 739 under and 0 over.
  - Every shortfall is within that measure's unresolved members (7,554
    entries, 186 bioguides). None is a withdrawal.
  - Measures short by Congress: 117th 380 of 583, 118th 268 of 461, 119th 91
    of 4,487.
  - At the read, 174 of the 186 bioguides had exactly one `officials` row,
    after cc-345's adoption. Nothing re-resolved a stamped measure then;
    cc-352's re-read (above) does, from its merge.
  - Actions: 51,419 `proposal_actions` rows, equal to the stamps' sum of
    `actions_stored`.
  - Titles: 1,236 filled, 4,167 the same, 128 kept because they differ.
  - Introduced dates: 1,485 filled, 1,105 placeholders replaced, 2,933 the
    same, 8 kept.
  - HR 1 of the 119th is unchanged: "One Big Beautiful Bill Act",
    `cosponsor_count` 0, `action_count` 59 (59 stored).
- **The dispatched runs, 11-27 06:05Z to 12-01 02:16Z:**
  - 34 runs, each `partial` and stopped on `max_minutes`, all with 0
    `rows_failed` and 0 failures.
  - 34 arms, each reaped `succeeded: GHA`. 0 `missed`. No run rested on
    `next_due_at`.
  - The two long gaps, 11-28 19:41Z → 11-29 03:25Z and 11-29 20:06Z → 11-30
    06:30Z, are the nightly's yield and the holds after it. The 11-29 03:23Z
    and 11-30 06:27Z arms carry `ramp until`.

  | UTC day | runs | measures | db ms a measure (mean) | max |
  |---|---|---|---|---|
  | 11-27 | 8 | 1,199 | 533 | 5,381 |
  | 11-28 | 9 | 1,605 | 522 | 1,581 |
  | 11-29 | 8 | 1,500 | 274 | 4,292 |
  | 11-30 | 8 | 1,030 | 445 | 5,156 |

  - Three runs took the full 15 minutes for few measures, because they made
    fewer requests, not because of database time:
    - 11-29 17:25Z: 70 measures, 270 requests.
    - 11-30 15:50Z: 39 measures, 147 requests.
    - 11-30 18:10Z: 17 measures, 63 requests.
  - The rows carry no key for their slowest measure. 11-27's 5,381 ms is
    119-SRES-817 (above).

**Receipts (cc-353, prod at 00:19–00:20Z 12-02).**

- **The re-reads drained by the 23:45Z 12-01 run.** cc-352's code reached
  `main` at 04:49:34Z 12-01. The eight dispatched runs from 06:40Z re-read
  811 measures: 38, 114, 114, 98, 102, 125, 143 and 77. The first run
  selected 803. The rest became eligible as their 24 hours passed.
  - Together they inserted 7,077 cosponsor rows and set 264 sponsors.
  - The 23:45Z run read `rereads_remaining` 0, then stamped 104 unstamped
    measures.
  - Database time a re-read was 36–1,005 ms, by run.
- **One failure.** The 06:40Z run named `119-HR-30` (`no response:
  terminated`), with `rows_failed` 1. A later run read it again: no re-read
  waits now, and no failure was named after 06:40Z.
- **Waiting at 00:19:41Z:** `rereads_waiting` 0, `rereads_within_24h` 1.
  - The one is `119-HR-2424`. Its sponsor, LaMalfa (`L000578`), was
    unresolved when the measure was stamped, before cc-345's apply
    (02:27:57Z 12-01). He now has one row.
  - It becomes selectable 24 hours after its stamp.
- **The fill:** 5,807 of 9,078 measures are stamped, with 1 `not_found`.
  - By Congress: 117th 583 of 759, 118th 461 of 640, 119th 4,763 of 7,679.
  - Voted: 1,569 of 1,569, with 0 never asked.
- **Cosponsors:** 58,430 non-withdrawn rows (and 34 withdrawn) against the
  source's 58,736.
  - Per measure: 5,583 equal, 223 under (739 at cc-348) and 0 over.
  - Each of the 223 is short only by members with no `officials` row: 306
    entries over 12 of FIX-1464's 13 held members. 0 hold a member who now
    resolves.
  - By member: Maloney 55, Waltz 55, Mullin 42, Bishop 28, Sinema 27,
    Chavez-DeRemer 23, Menendez 19, Molinaro 16, Romney 14, Inhofe 13,
    Haaland 7, Long 7.
- **Sponsors:** 5,794 set and 12 `unresolved_none` (276 at cc-348).
  - 11 are held members: Mullin 4, Bishop 2, Menendez 2, and Long, Molinaro
    and Waltz 1 each.
  - The twelfth is `119-HR-2424`, above.
- **Actions:** 52,376 rows, equal to the stamps' `actions_stored` sum.
- **The dispatcher, 04:17Z 12-01 to 00:03Z 12-02:** 9 arms and 9 reaps, all
  `succeeded: GHA`, 0 missed. 901.7–924.2 s a unit.
- **The cosponsor arm:** one unit since 04:00Z 12-01, at 10:59:00Z, took
  19.6 s for 51,329 rows.
  - Edges: 51,329, equal to the non-withdrawn rows created before that unit.
  - 7,101 newer rows wait for the next cycle.

**Receipts (cc-358, prod at 03:49Z 12-03; FIX-1452 closed).** Nothing the
re-reads owe is left. `rereads_waiting` and `rereads_within_24h` both read 0.
`119-HR-2424` was re-read by the 04:25:52Z 12-02 run, and its sponsor was set.
Of the 20 runs since the merge, only the 06:40Z 12-01 run named a failure.
That measure, `119-HR-30`, was re-read at 09:01:11Z 12-01 by the next run,
and now holds 60 of its 60 cosponsors (`scripts/fix1452-read-failed-keys.sql`).
812 stamps carry `rereads`. Voted measures stand at 1,573 of 1,573, with 0
never asked and 0 over. The 242 measures under the source's count (117th 115,
118th 94, 119th 33) are short only by 12 members with no `officials` row:
Mullin 61, Maloney 55, Waltz 55, Bishop 28, Sinema 27, Chavez-DeRemer 23,
Menendez 19, Molinaro 16, Romney 14, Inhofe 13, Haaland 7, Long 7. The 14
unresolved sponsors are all theirs: Mullin 7, Bishop 2, Menendez 2, Long,
Molinaro and Waltz 1 each. The unvoted fill has 7,706 of 9,119 measures
stamped. The 02:05Z 12-03 run left 1,410. At about 170 a run, the fill ends
about the 23:45Z 12-03 run, and the first run to carry `next_due_at` follows
it. No run carries one yet.

**Receipts (cc-363, prod at 05:03–05:04Z 12-05).**

- **The fill ended at the 04:25:55Z 12-04 run** (`7eec4e00`): `complete` /
  `done`, 14 measures, 0 remaining, 687 ms a measure. It wrote no
  `next_due_at`, because its selection was not empty.
- **The unit now rests on `next_due_at`:**
  - `c15745f3` (06:30:53Z 12-04) selected 0 and wrote `next_due_at`
    18:30:59Z.
  - `eafb0c2d` was armed 18:31Z, started 18:35:54Z, selected 0 and wrote
    06:35:58Z 12-05.
  - So the unit runs twice a day, about 12 hours apart.
- **The dispatcher since 04:00Z 12-01:** 33 runs, 33 reaps, every one
  `succeeded: GHA`, 0 missed.
  - One named failure since cc-358: `119-HR-1537` in the 16:10Z 12-03 run
    (a 503 from congress.gov's titles endpoint).
  - 3,599 measures at **489 ms of database time a measure** (by day: 361,
    481, 513, 565).
  - The slowest run was 11:25Z 12-03 (`12ce0995`, 901 ms a measure). The
    slowest measure was 9,059 ms, in the 13:50Z 12-03 run.
- **The set at 05:04Z 12-05:** 9,134 of 9,164 measures stamped.
  - By Congress: 117th 759 of 759, 118th 640 of 640, 119th 7,735 of 7,765.
  - The 30 unstamped measures came with the 12-04 nightly and wait for the
    06:35Z run. One of them is voted (`119-SRES-979`), so voted reads 1,579
    of 1,580 with 1 never asked.
  - 4 are `not_found`.
  - Because the unit rests 12 hours, never-asked reads 0 only between the
    run after a nightly and the next nightly.
- **Cosponsors:** 102,022 non-withdrawn rows (and 48 withdrawn), against
  the source's 102,467.
  - By measure: 8,797 equal, 333 under, 0 over.
  - Every one of the 333 is short only by members with no `officials` row:
    445 entries over FIX-1464's twelve held members. Mullin 105, Waltz 65,
    Maloney 58, Bishop 44, Sinema 35, Chavez-DeRemer 27, Menendez 27, Romney
    23, Inhofe 21, Molinaro 20, Long 13, Haaland 7.
  - The 25 unresolved sponsors are all theirs too: Mullin 13, Menendez 4,
    Bishop 3, and Inhofe, Long, Molinaro, Sinema and Waltz 1 each.
- **Actions:** 66,348 rows, equal to the stamps' `actions_stored` sum.
- **The cosponsor arm since 12-01:** six units, none setting a backoff (wall
  time and rows each):
  - 10:59Z 12-01, 19.6 s, 51,329;
  - 01:19Z 12-02, 30.3 s, 58,430;
  - 16:29Z 12-02, 46.7 s, 69,115;
  - 07:17Z 12-03, 50.7 s, 81,780;
  - 21:51Z 12-03, 51.0 s, 95,929;
  - 13:17Z 12-04, 50.5 s, 102,022.

  At the read, the 102,022 `co_sponsorship` edges equal the non-withdrawn
  rows, all created before the last unit, with 0 since. The 03:25Z 12-05
  cycle (cc-360's body) skipped the arm as unchanged.
  `fix1456-read-cosponsor-arm.sql` splits the rows only at the last unit, so
  the two 12-03 units were not read against the rows created before them.

**Receipts (cc-374, prod at 23:54–23:55Z 12-07; FIX-1459 recorded on
Craig's ruling, FIX-1453 not recorded).** Read it:
`fix1452-read-runs.sql`, `fix1452-read-fill.sql`, and
`scripts/fix1453-read-unstamped.sql`, which dates each unstamped measure
against the newest run that closed with nothing remaining.

- **The runs since cc-363's read:**

  | started (UTC) | wall | selected | stamped | remaining | stop | `next_due_at` |
  |---|---|---|---|---|---|---|
  | 06:41Z 12-05 | 141 s | 27 | 27 | 0 | done | — |
  | 08:45Z 12-05 | 6 s | 0 | 0 | 0 | done | 20:46:01Z 12-05 |
  | 04:15Z 12-06 | 987 s | 32 | 9 | 23 | max_minutes | — |
  | 06:35Z 12-06 | 564 s | 23 | 23 | 0 | done | — |
  | 08:50Z 12-06 | 1 s | 0 | 0 | 0 | done | 20:50:56Z 12-06 |
  | 07:15Z 12-07 | 8 s | 0 | 0 | 0 | done | 19:16:04Z 12-07 |
  | 21:25Z 12-07 | 118 s | 29 | 29 | 0 | done | — |
  | 23:30Z 12-07 | 4 s | 0 | 0 | 0 | done | 11:30:56Z 12-08 |

- **What gave the unit work on 12-06** was the 12-05 nightly's 32 new
  measures.
  - The 08:45Z 12-05 run had rested the unit until 20:46Z. The nightly and
    its landing hold kept it until 04:15:52Z 12-06.
  - That run selected the 32 and stopped at `max_minutes` after 9: 35
    requests in 987 s, of which 7.4 s was database time (822 ms a measure).
  - The 06:35:56Z run stamped the other 23 in 564 s: 88 requests, 446 ms a
    measure, 659 cosponsors inserted.
  - Both were slow per request: 28 s and 6.4 s, against 1.1–1.4 s on 12-05
    and 12-07. The time was spent outside the database.
- **Each rest held:** every run that wrote a `next_due_at` was followed by a
  run that started after it. The 23:30Z 12-07 run's rest, 11:30:56Z 12-08, is
  still ahead.
- **One reap of 42 since 12-01 is not `succeeded: GHA`:** 20:03:00Z 12-07,
  `failed: GHA no congress_bill_details row within 2700 s of the request`
  (armed 19:17:00Z).
  - Its GitHub run, 47900113809 (created 19:20:28Z), still read `queued` at
    23:54Z.
  - The dispatcher went into its cooldown. After the nightly, the 21:25Z run
    stamped the 12-07 nightly's 29 measures. 0 missed.
- **Unstamped at 23:55Z: 3 of 9,225 measures:** `119-HRES-539`, `119-S-27`
  and `119-SJRES-53`.
  - Their refs were created 2026-04-22 04:26–04:33Z.
  - Each ref's `entity_id` has no `proposals` row (and, on the clone, no
    `bill_details` row). The unit cannot stamp them, so they are never
    selected.
  - These are the three cc-363 counted among its 30. The other 27 were
    stamped at 06:41Z 12-05.
  - Every other measure is stamped. Voted: 1,580 of 1,580, never asked 0.
  - Those three are older than the newest emptied run (23:30:53Z 12-07), so
    FIX-1453's condition as written does not hold. Its receipt waits on
    whether refs with no proposal count.
- **The refs with no proposal are gone from prod (cc-378, Craig's ruling F of
  12-07):** a `congress_gov` ref whose `entity_id` has no `proposals` row is
  deleted.
  - Read 3 (`scripts/fix1453-read-orphan-refs.sql`, 03:32:20Z 12-08) found
    16: the three measures above and thirteen keys that are not measure-shaped
    (`119-S-25-18`, `119-S-12-29`, `119-S-24-5`, `119-S-12-10`,
    `119-S-25-50`, `119-S-12-38`, `119-S-55-47`, `119-S-12-33`, `119-S-13-6`,
    `119-S-12-27`, `119-S-25-1`, `119-S-24-6`, `119-S-129-4`).
  - All 16 were created 04:26:12–04:35:11Z 2026-04-22. No `votes` or
    `bill_details` row names an `entity_id`, and each key and each
    `entity_id` is on one row. The clone held the same 16 rows, byte for
    byte.
  - `20261208001000_fix1453_delete_refs_with_no_proposal.sql` deleted them
    in cc-378's push (04:11:51–04:11:54Z 12-08). Its NOTICE: "deleted 16
    rows; congress_gov proposal refs with no proposals row: 0".
  - The rows are kept whole in
    `docs/audits/2026-12-08-fix1453-refs-with-no-proposal.tsv`; any one goes
    back by one INSERT, as its header gives it.
- **Database time a measure since 12-01:** 41 runs, 28 of which stamped,
  carried 3,687 measures at **487 ms a measure**. The slowest run was 901 ms
  a measure (11:25Z 12-03), and the slowest measure took 9,059 ms. By day:
  361, 481, 513, 565, 56, 552, 556. cc-348's table for 11-27 → 11-30 is the
  baseline before it.
- **The fill at 23:54Z:**
  - Stamped 9,222 of 9,225: 117th 759 of 759, 118th 640 of 640, 119th 7,823
    of 7,826. 4 are `not_found`.
  - Cosponsors: 102,993 non-withdrawn and 48 withdrawn, against the source's
    103,438. 8,885 measures equal, 333 under (each short only by members
    with no `officials` row), 0 over.
  - Actions: 66,659.

**Receipts (cc-376, prod at 01:27:58–01:28:29Z 12-09; FIX-1453 recorded on
ruling F).** Read it: `scripts/fix1453-read-unstamped.sql`,
`fix1452-read-runs.sql`, `fix1453-read-orphan-refs.sql`, and
`scripts/fix1453-read-measure-keys.sql`, which reads whether the three
measure keys have a ref again.

- **The runs since cc-374's read:**

  | started (UTC) | wall | selected | stamped | remaining | stop | `next_due_at` |
  |---|---|---|---|---|---|---|
  | 11:35Z 12-08 | 5 s | 0 | 0 | 0 | done | 23:35:58Z 12-08 |
  | 23:40Z 12-08 | 117 s | 30 | 30 | 0 | done | — |

  - Each rest held. The 23:30Z 12-07 run rested the unit to 11:30:56Z 12-08,
    and the next run started at 11:35:53Z. That run rested it to 23:35:58Z,
    and the next started at 23:40:58Z.
  - The 23:40Z run stamped the 12-08 nightly's 30 measures with 113 requests
    and 60 ms of database time a measure. It inserted 265 cosponsors and 101
    actions.
- **Unstamped at 01:27:58Z 12-09: 0 of 9,252 measures.** The newest emptied
  run started at 23:40:58Z 12-08.
- **Refs with no proposal: 0.** cc-378 deleted the 16. The 04:26–04:36Z
  2026-04-22 window now holds 181 `congress_gov` proposal refs (197 less the
  16), of 9,989 in all.
  - `119-HRES-539`, `119-S-27` and `119-SJRES-53` have no ref under their
    key now.
- **Reaps since 12-01: 44, of which 43 read `succeeded: GHA`.** The other is
  20:03:00Z 12-07, `failed: GHA no congress_bill_details row within 2700 s of
  the request`. 0 missed.
  - Its GitHub run, 47900113809 (created 19:20:28Z 12-07), still read
    `queued` at 01:19Z 12-09, with `updatedAt` at its creation instant. It
    never started.

**Receipts (cc-392, prod at 01:42:26–01:42:52Z 12-11).** Read it:
`scripts/fix1452-read-runs.sql`, `scripts/fix1453-read-unstamped.sql`, and
`gh run list` / `gh run view` (01:24Z 12-11).

- **The runs since 23:42Z 12-08.** Each is the GitHub run the dispatcher
  requested, reaped `succeeded: GHA`.

  | started (UTC) | GHA run | wall | selected | stamped | `next_due_at` |
  |---|---|---|---|---|---|
  | 01:45:53Z 12-09 | 48207510909 | 4 s | 0 | 0 | 13:45:57Z 12-09 |
  | 13:50:53Z 12-09 | 48316788618 | 4 s | 0 | 0 | 01:50:56Z 12-10 |
  | 01:55:51Z 12-10 | 48452341128 | 92 s | 24 | 23 (1 not found) | — |
  | 04:00:57Z 12-10 | 48468656005 | 11 s | 0 | 0 | 16:01:08Z 12-10 |
  | 16:05:55Z 12-10 | 48588309206 | 3 s | 0 | 0 | 04:05:58Z 12-11 |

  - Each rest held, and each next run started 4–5 minutes after its
    `next_due_at`.
  - The 01:55Z run took the 12-09 nightly's measures. It made 84 requests at
    509 ms of database time a measure, inserted 53 cosponsors and 110
    actions, and set 23 sponsors.
  - All 48 `congress_bill_details` rows since 12-01 name a GitHub run, so none
    has no dispatch behind it.
  - Of 49 reaps since 12-01, 48 read `succeeded: GHA`. The other is still
    20:03:00Z 12-07.
- **Unstamped at 01:42:48Z 12-11: 41 of 9,317 measures**, 4 of them voted.
  Every one was created by the 12-10 nightly (21:06:42–21:06:55Z). None was
  created before the newest emptied run (16:05:55Z 12-10). The unit rests to
  04:05:58Z 12-11, and that run is the next to take them.
- **The stuck runs.** These runs still read `queued`, each with `updatedAt` at
  its creation instant, about 78 h on:
  - `bill-details` 47900113809 (created 19:20:28Z 12-07);
  - two `platform-snapshot` runs, 47900089485 (19:20:10Z 12-07) and
    47900834940 (19:30:10Z 12-07). The second was made at 19:30, not 19:20.

  None has started. `--limit 100` of `platform-snapshot.yml` reaches back
  only to 09:00Z 12-10 (it runs every 10 minutes), so read them with
  `--status queued`. Nothing here cancels or deletes a run.

**Receipts (cc-397, prod at 02:41:32–02:41:36Z 12-12).** Read it:
`scripts/fix1452-read-runs.sql`, `scripts/fix1453-read-unstamped.sql`, and
`gh run list --workflow bill-details.yml --limit 6` (02:40Z 12-12).

- **The runs since cc-392's read (01:42Z 12-11).** Each is the
  `workflow_dispatch` GitHub run the dispatcher requested, reaped
  `succeeded: GHA`.

  | started (UTC) | GHA run | wall | selected | stamped | `next_due_at` | reaped |
  |---|---|---|---|---|---|---|
  | 04:10:57Z 12-11 | 48711228429 | 190 s | 41 | 41 | — | 04:15:00Z, 189,947 ms |
  | 06:15:54Z 12-11 | 48726879507 | 7 s | 0 | 0 | 18:16:00Z 12-11 | 06:17:00Z, 6,676 ms |
  | 18:20:54Z 12-11 | 48846190263 | 4 s | 0 | 0 | 06:20:58Z 12-12 | 18:21:00Z, 3,912 ms |

  - The 04:10Z run started 5 minutes after the 04:05:58Z rest. It took the
    12-10 nightly's 41 measures:
    - 152 requests, at 254 ms of database time a measure (the slowest
      1,373 ms);
    - 282 cosponsors and 158 actions inserted, and 41 sponsors set;
    - 0 failed and 0 not found.
  - It closed with remaining 0 and no `next_due_at`. The next run started
    about 2 h later, found nothing and set the 12 h rest. The run after it
    started 4 minutes 54 s after that rest.
  - All 51 `congress_bill_details` rows since 12-01 name a GitHub run, so
    every run had a dispatch behind it. Of 52 reaps since 12-01, 51 read
    `succeeded: GHA`. The other is still 20:03:00Z 12-07. None was missed.
- **Unstamped at 02:41:36Z 12-12: 27 of 9,344 measures**, 2 of them voted.
  - Every one was created by the 12-11 nightly (21:07:01–21:07:03Z). None was
    created before the newest emptied run (18:20:54Z 12-11).
  - None of cc-392's 41 is still unstamped.
  - The unit rests until 06:20:58Z 12-12, and that run is the next to take
    them.

**Receipts (cc-405, prod at 08:10:26–08:10:38Z 12-13).** Read it:
`scripts/fix1452-read-runs.sql`, `scripts/fix1453-read-unstamped.sql`, and
`gh run list --workflow bill-details.yml --limit 6` (08:05Z 12-13).

- **The runs since cc-397's read (02:41Z 12-12).** Each is a
  `workflow_dispatch` GitHub run the dispatcher requested, `success`, reaped
  `succeeded: GHA`:

  | started (UTC) | GHA run | wall | selected | stamped | `next_due_at` | reaped |
  |---|---|---|---|---|---|---|
  | 06:25:52Z 12-12 | 48941463175 | 141 s | 27 | 27 | — | 06:29:00Z, 141,444 ms |
  | 08:35:51Z 12-12 | 48953056964 | 4 s | 0 | 0 | 20:35:54Z 12-12 | 08:37:00Z, 3,249 ms |
  | 04:45:52Z 12-13 | 49068198855 | 773 s | 56 | 56 | — | 04:59:00Z, 773,328 ms |
  | 07:05:51Z 12-13 | 49079987621 | 4 s | 0 | 0 | 19:05:54Z 12-13 | 07:07:00Z, 3,800 ms |

  - The 06:25Z run took the 12-11 nightly's 27: 100 requests, 729 ms of
    database time a measure (the slowest 1,051 ms), 129 cosponsors and 143
    actions inserted, 27 sponsors set, 0 failed and 0 not found.
  - The 04:45Z run took the 12-12 nightly's 56: 196 requests, 333 ms a measure
    (the slowest 503 ms), 87 cosponsors and 159 actions inserted, 56 sponsors
    set, 0 failed and 0 not found.
  - The 20:35:54Z 12-12 rest ended inside the nightly's yield; the dispatcher
    armed the unit again at 04:41Z 12-13, under the ramp after the landing hold
    (`landing_until` 04:20:24Z 12-13, the nightly's 6,508 s wall × 3).
  - All 55 `congress_bill_details` rows since 12-01 name a GitHub run. Of 56
    reaps since 12-01, 55 read `succeeded: GHA`; the other is still 20:03:00Z
    12-07. None was missed.
- **Unstamped at 08:10:38Z 12-13: 0 of 9,400 measures** (0 voted). The newest
  emptied run started 07:05:51Z 12-13.

### The vote-rolls walker (FIX-1448)

`public.vote_rolls` (cc-331, `20261127000000`) holds one row per federal roll:
what the roll's own source prints. That is its totals (`yea`, `nay`,
`present`, `not_voting`), its result and result text, title, question,
majority requirement, the tie-breaker when cast, and the House's party totals.
`votes` is not the official count: it holds a row only for a member with an
`officials` row. Read a roll's count and result from here.

- **NULL** means the file read does not carry the field. An empty element
  inside a present totals block is 0.
- **`detail_source`** says which per-roll file filled the row: `clerk_xml` or
  `lis_roll_xml`. A Senate row with `list_fetched_at` and no detail carries
  only its session list's fields: the question, the title (`<vote_title>;
  <document text>`), the short result (`Agreed to`), yeas, nays and the date.
- **The merge** (`vote-roll-row.ts`): a list fills only what is NULL and never
  a per-roll file's field. A later per-roll read replaces an earlier one.

Who writes it:

1. **The nightly's votes phase** (`votes.ts`) upserts the row for each new
   roll whose vote rows it writes, from the XML it already parsed. A failed
   write is logged and counted on the `congress_votes` row's metadata
   (`vote_rolls_written` / `_failed` / `_unbuilt`) and never fails the phase.
2. **The walker** (`packages/data/src/pipelines/congress/vote-rolls.ts`,
   `data:vote-rolls`) is the backfill and the net. Each run, in order:
   - **seed:** a row for every federal `roll_call_id` in `votes` that has none.
     The read is a loose walk of `votes_roll_call` (`SEED_SQL`), one index
     probe a roll, never a scan of `votes`. Other shapes are counted.
   - **Senate lists:** one GET of `vote_menu_<congress>_<session>.xml` for
     each session with an unlisted, undetailed row. Six, ever.
   - **House files:** rows with no detail, newest first, from
     clerk.house.gov, 750 ms plus jitter apart, up to `--house-limit` (500).
   - **Senate files:** the same from senate.gov at `SENATE_PACE_MS`, up to
     `--senate-limit` (20). They run in one order, but rows whose list result
     reads against their count go first. Those are a tie (the Vice President's
     vote lives only in the per-roll file), or more yeas than nays under a
     word in `LIST_RESULT_WORDS.negative` (`Rejected`, `Veto Sustained`, `Not
     Guilty`, `Not Sustained`: three-fifths, two-thirds, an acquittal). A row
     with NULL counts never goes first (FIX-1463, cc-340; 132 such rolls on
     11-28).

**senate.gov's allowance is the nightly's first (D6).** senate.gov serves
programmatic clients a few dozen GETs and then answers 403 (FIX-1372). The
walker asks senate.gov nothing from 15:00Z until the nightly's votes phase
(`congress_votes`) has closed, or 06:00Z if it never does, and takes at most
20 Senate rolls a run. `--senate-limit 0` sends senate.gov nothing, the lists
included.

**Stops.** Between rolls: `--max-minutes`, and a supervised session holding the
box. Per host: its limit; a 403 / 429 still blocked after 30 s and 120 s stops
that host for the run; so do three transients in a row. A non-roll body (the
clerk answers a missing roll 200 with an error) or a 404 is stamped in
`detail_error` and not asked again for 7 days. A stop is not a failure.

**What it cost prod: cc-331's chunk** (2026-11-27 09:00:42–09:02:15Z, from
the terminal: `--house-limit 50 --senate-limit 10`):

| step | figure |
|---|---|
| seed | 4,802 roll ids (5 synthetic, not seeded), 4,797 rows inserted in 536 ms. The read alone, `EXPLAIN (ANALYZE, BUFFERS)` at 09:00Z: 1,906 ms, 4,802 index-only probes of `votes_roll_call`, 15,626 buffers hit, 3,174 read, 1,890 heap fetches |
| six Senate lists | 6 GETs, all 200; 2,223 Senate rows filled, 0 missing from a list; 829 ms of database time |
| 50 House + 10 Senate files | 66 GETs (16 to senate.gov with the lists), all 200, no retry; 43 ms of database time a roll (median 27, p90 33, max 898) |
| the run | 89.7 s |

- **Source against stored:** the 50 newest House rolls store 21,611 rows
  against 21,620 source casts; the 10 newest Senate rolls 1,000 / 1,000. No
  roll stores more rows than its source counts.
- **The lists filled every Senate result.** All 1,893 Senate rolls whose
  stored `vote_result` is empty (FIX-1260 fixed the read for new rolls only)
  now carry the list's result in `vote_rolls`.

Run it:

```powershell
# local — the .env.local in force must point at Docker
pnpm --filter @civitics/data data:vote-rolls -- --dry-run --house-limit 5 --senate-limit 0
pnpm --filter @civitics/data data:vote-rolls -- --apply --house-limit 20 --senate-limit 5
# prod from the terminal (the PRIMARY checkout's packages/data; leaves .env.local alone)
# — only under a manual hold while the dispatcher row is live (below)
pnpm exec tsx --env-file=../../.env.local.prod src/pipelines/congress/vote-rolls.ts --apply --allow-prod --house-limit 50 --senate-limit 10
```

**The dispatcher row is live.** `20261127001000` (cc-331, pushed 2026-11-27
09:13:15Z) is a mirror of bill-details: `stale_after 2 hours`, `yield_to
{nightly}`, budget 2,700 s. Its exclusion group is its own, `vote-rolls`: it
shares no key and no host with the congress.gov walkers. It arms
`gha_dispatch_request_vote-rolls`, and `/api/cron/gha-dispatch/vote-rolls-request`
(every 5 min) fires `vote-rolls.yml` with `max_minutes` "15" and consumes it.

- **The unit.** Anchor: the newest closed `congress_vote_rolls` row, a
  terminal run's included, or the `metadata.next_due_at` (now + 12 h) a run
  with nothing left reports. End: step 3b ends the request on that one row
  (`reaped … succeeded: GHA`). Orphan: a run open at its budget is reaped; a
  SIGTERM at the workflow's 60-min cap is closed by the mark-killed step.
  Shared: senate.gov and clerk.house.gov with the nightly; the seed's index
  walk of `votes_roll_call`. It writes `vote_rolls`, and, with the casts
  switch on (below, from cc-359), INSERTs a Senate roll's missing rows into
  `votes`; it never updates or deletes a `votes` row.
- **The dispatcher is the walker's only starter.** A hand run shares the
  concurrency group with a dispatched one. Start one only under a manual hold.
- **The pace.** 15 minutes when 2 hours stale: up to 500 House and 20 Senate
  rolls a run. The House (~2,570 rolls on prod) takes about six runs. The
  Senate trickle (~2,200) takes about two weeks of runs outside the quiet span.
  With the casts on, queue B takes up to 4 of the 20 while queue A has rows.
- **The first due** was two hours after cc-331's chunk row closed (09:02:14Z),
  not at the push.

Read it:

```powershell
node scripts/db-query.mjs --prod --timeout 15s "SELECT ticked_at, decision, reason, unit_ms FROM public.dispatch_log WHERE job = 'vote-rolls' ORDER BY id DESC LIMIT 6"
node scripts/db-query.mjs --prod --timeout 15s "SELECT status, started_at, completed_at, rows_inserted, rows_updated, rows_failed, metadata->>'stop' AS stop, metadata->>'rolls_detailed' AS detailed, metadata->'house'->>'stop' AS house_stop, metadata->'senate'->>'stop' AS senate_stop, metadata->>'senate_window' AS window, metadata->>'remaining_house' AS house_left, metadata->>'remaining_senate' AS senate_left, round((metadata->>'db_ms_total')::numeric / nullif((metadata->>'rolls_detailed')::int, 0)) AS db_ms_a_roll FROM public.data_sync_log WHERE pipeline = 'congress_vote_rolls' ORDER BY started_at DESC LIMIT 3"
node scripts/db-query.mjs --prod --timeout 15s "SELECT chamber, count(*) AS rolls, count(*) FILTER (WHERE detail_fetched_at IS NOT NULL) AS detailed, count(*) FILTER (WHERE list_fetched_at IS NOT NULL) AS listed, count(*) FILTER (WHERE detail_error IS NOT NULL) AS errors FROM public.vote_rolls GROUP BY chamber"
gh run list --workflow vote-rolls.yml -L 3
```

The records' read file (cc-353): `scripts/fix1448-read-nightly-rolls.sql`.
It reads the nightly's `congress_votes` rows since an instant, and the newest
stored roll of each chamber with its row. It also reads every roll after a
date, its stored rows beside its totals, and the per-chamber count. Run it
with `--prod --timeout 30s --file`.

`partial` is a stop on purpose (a host's limit, a block, the quiet span,
`max_minutes`), and the next run continues. `skipped` means a held session
before the first write; `failed` is a database error (stop `db_error`). The
summary line names each host's stop, the window and `db_ms/roll`.

**Stop it:** `scripts/fix1448-revert-vote-rolls-row.sql` through the gate, from
the PRIMARY:
`node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1448-revert-vote-rolls-row.sql`.
With no row the poll reads no request and fires nothing. A run in flight stops
between rolls on a claimed session, or by `gh run cancel`. `vote_rolls` rows
stay: nothing reads them until cc-332.

**Receipts (cc-348, prod at 02:46–02:48Z 12-01).**

- **The House is whole.** The seed's index walk finds 2,574 stored House
  rolls. All 2,574 have a row and all are detailed (`clerk_xml`), with 0
  `detail_error`. Every run since 11-27 22:21Z stops the House on
  `none_left`.
- **Every Senate roll is listed.** 2,223 stored Senate rolls, 2,223 rows,
  all listed. 490 are detailed: 70 on 11-27, then 140, 120 and 140 a day.
  - At 01:36Z 12-01, 1,733 were left.
  - At the last three days' 133 a day, the trickle ends about 12-14.
- **The pick's first key is spent (FIX-1463).**
  - It selects 0 undetailed rows, against 132 at 03:40Z 11-28.
  - 0 list-only rolls read against their count, against 107 on 11-27 and 91
    at 04:37Z 11-28.
  - 39 rows carry a `tie_breaker`, each a Yea by the Vice President on a
    50–50, 49–49 or 48–48 roll. These are cc-332's 39 affirmative ties.
  - `senate-119-1-00372`, HR 1's passage, was read at 08:46:26Z 11-28:
    `lis_roll_xml`, `1/2`, "Bill Passed (50-50, Vice President of the United
    States, voted Yea)".
- **Stored against source.** Of the 3,064 rolls that carry all four counts,
  0 store more member rows than the source's total, and 385 store exactly it.
  - Stored rows against source casts: House 915,836 against 1,113,625, Senate
    47,313 against 48,997.
  - The shortfall is cc-340's census (FIX-1464). It was not re-read here.
  - The walk also finds 5 synthetic ids, and no `vote_rolls` row lacks a
    stored roll.
- **The nightly's write has not fired since the landing.** The 11-28, 11-29
  and 11-30 nightlies stored no new roll (`vote_rolls_written` 0). The newest
  stored rolls carry the seed's rows: `2026-house-327` (stored 11-19) and
  `senate-119-2-00279` (stored 11-21).
- **The runs, 11-27 11:06Z to 12-01 01:36Z:**
  - 35 dispatched runs, each `partial` with stop `done` and 0 `rows_failed`.
  - 35 arms, each reaped `succeeded: GHA`. 0 `missed`.
  - 11 Senate halves stopped on the quiet span (`window`).
  - Database time per run was 4–129 ms a roll. The largest single roll took
    1,044 ms, at 07:31Z 11-29.

**Receipts (cc-353, prod at 00:18:24Z 12-02).**

- **The nightly's first new rolls since the landing.** The 12-01 nightly
  (GHA `46744956809`, `congress_votes` 21:07:31–21:08:11Z) stored 6 rolls and
  1,932 rows: `2026-house-328` to `331` (voted 11-30 and 12-01), and
  `senate-119-2-00280` and `00281`.
  - It wrote their `vote_rolls` rows itself: `vote_rolls_written` 6,
    `_failed` 0, `_unbuilt` 0. Each row was created at 21:08:11.50Z, detailed
    (`clerk_xml`, `lis_roll_xml`).
  - `short_rolls` is `[]` and `rows_failed` 0. Each roll stores its whole
    source total: 433 of 433 a House roll, 100 of 100 a Senate roll.
- **The House is whole:** 2,578 rolls, all detailed, 0 errors.
- **The Senate trickle:** 2,225 rolls, 652 detailed and 1,573 list-only
  (1,733 at 01:36Z 12-01). That is 160 in 22.7 hours. At that pace it ends
  about 12-11.

#### Senate casts by LIS id (FIX-1483, cc-359)

Until cc-367 the nightly resolved a Senate cast by `lastname:STATE` over the
sitting, elected senators (FIX-940); since cc-367 it resolves by LIS id too
(§One Senate key, below). Before, a former senator's row took no Senate vote,
and nothing read a stored Senate roll's file again. Every `<member>` of a
Senate roll file carries `<lis_member_id>`. With the casts switch on, the
walker inserts the casts a Senate roll is missing, from the file it already
fetches (`senate-casts.ts`).

- **The switch.** A `pipeline_state` row, key `vote_rolls_casts`, value
  `{"enabled": true}` (`20261203001000`). The walker reads it once a run, at
  its start. No row, or anything but `true`, is the walker before cc-359,
  statement for statement; the switch read is the one statement it adds. A
  dry run plans the casts with the switch off. Before the stamp columns
  existed it planned them without stamps (every detailed roll queue B).
- **The key (D1).** It is built at each run, in memory. The two
  congress-legislators feeds (`legislators-current.json` and
  `legislators-historical.json`, floors 500 and 10,000) map an LIS id to a
  bioguide. The nightly's bioguide map maps the bioguide to the row: every
  `officials` row carrying `source_ids.congress_gov`, any tier, first by id.
  An LIS id the feeds list for two bioguides resolves to neither. No name is
  in the path, and nothing is written to `officials`.
- **The floors (D3).** Either of these refuses the Senate files for the run:
  a feed that fails its fetch or floor, or fewer than 90 sitting senators
  resolving from their LIS id to their row. The senate host stops
  `no_member_map`, named on the run row, and no roll file is asked for. The
  House and the session lists run as before.
- **One GET, one transaction a roll (D4).** After the file parses, in order:
  - the roll's stored `votes` rows;
  - `planRoll` (the re-read walker's, unchanged), with the members keyed by
    LIS id;
  - the re-read walker's insert: roll-level fields from the stored rows,
    `primary_source*` from the proposal, `ON CONFLICT (roll_call_id,
    official_id) DO NOTHING`;
  - the detail, then the stamp.

  All of it commits or none does. A failure leaves the roll undetailed for
  the next run.
- **The stamp (D5).** `vote_rolls.casts_read_at` and `casts_detail` carry:
  - `in_file`, `stored`, `inserted` and `from_stamp`;
  - `refused`: planRoll's reason and detail, or null;
  - `disagreements` and `stored_unreached`;
  - `unresolved`: each unresolved member's LIS id, `member_full`, state, the
    cast as printed, a live pair's partner, and why.

  Neither detail upsert (this walker's, the nightly's) names these columns,
  so a later detail keeps the stamp.
- **A refused roll (D6)** writes its detail and its stamp and no vote. It is
  not read again on its own; the reason is on the stamp and the run row.
- **The queues (D9).** Queue A is today's pick: rolls with no detail. Queue
  B is a detailed Senate roll with no stamp, oldest Congress first; each is a
  second GET.
  - B takes at most 4 of the run's 20 while A has rows, and the rest of the
    limit when it has none.
  - A file that gives no roll on B's read is stamped `{"error": …}` and
    rested 7 days.
- **Complete rolls cost no GET (D8).** Each run, in the database only, the
  walker probes the first 500 detailed, unstamped Senate rolls in queue B's
  order. Those whose stored rows reach `yea + nay + present + not_voting` are
  stamped `{"complete": true}`. B's pick is a prefix of the same order.
- **The stamps are a queue (D10).** Each run, before any request to
  senate.gov, the walker reads the stamps' unresolved LIS ids that now
  resolve. Up to 200 rolls carrying one are each planned from the stamp and
  written in one transaction, with no request. The file's other members stand
  in unresolved, so `insert_exceeds_gap` still reads the file's size. An
  entry whose member is now stored leaves the stamp.
- **Reported, never repaired (D7).** Two things are named and left: a stored
  cast that differs from the file's (`disagreements`), and a stored row whose
  official no LIS id of the file reaches (`stored_unreached`). No `votes` row
  is ever updated or deleted.
- **The run row (D11)** gains a `casts` block: the switch, the map's sizes
  and the feeds' `Last-Modified`, rolls from A and B, rows inserted and rows
  from stamps, rolls stamped complete, refused rolls, disagreements,
  `stored_unreached`, the distinct unresolved LIS ids with name and rolls,
  queue B left, the casts' database ms, and up to 25 per-roll lines. A run
  rests 12 hours only when queue A, the lists and queue B are all empty.

**Turn it off:** `scripts/fix1483-revert-vote-rolls-casts.sql` through the
gate, from the PRIMARY:
`node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1483-revert-vote-rolls-casts.sql`.
It sets the switch false and drops nothing. A run in flight finishes on the
switch it read; `gh run cancel` stops it. To undo the inserted rows, write a
DELETE of the Senate rolls' rows created inside the runs' spans as its own
file, and run it only on Craig's word.

**Read it:** `scripts/fix1483-read-senate-casts.sql`, with `--prod
--timeout 30s --file`. It reads:

- the last five runs' `casts` blocks;
- the Senate rows by Congress: detailed, stamped, complete, refused, file
  errors, and queues A and B left;
- the distinct unresolved LIS ids;
- the Senate `votes` rows created inside the runs that carried the casts, by
  Congress;
- any touched roll storing more rows than its four counts.

Its prod plan, read after the push, walks `votes` by a bitmap AND of
`votes_updated_at` and `votes_chamber_voted_at`, never a sequential scan.

Two more read files (cc-363), each `--prod --timeout 30s --file`:

- `scripts/fix1483-read-senate-casts-runs.sql`: every run since the merge
  (05:12:45Z 12-03), one line a run with the casts block's scalars only, the
  totals, runs with no casts block by quiet span, the Senate stamps by
  Congress and the held LIS ids' casts as printed. It reads `data_sync_log`
  by `idx_data_sync_log_pipeline` and `vote_rolls` whole, and no `votes`.
- `scripts/fix1483-read-stored-unreached.sql`: every stored row a stamp names
  `stored_unreached`. For each it reads the official, the stored row, the
  file's unresolved entries as the stamp keeps them, and the rows the read
  inserted on that roll. It makes no GET.

**Receipts (cc-359, 12-03).**

- **The prod dry run** (05:13:29–05:13:47Z, 5 senate.gov GETs, no write)
  read the feeds at `Last-Modified` 02 Dec 19:24:00Z. The map held 329 LIS
  ids and 722 bioguide rows, and **100 of 100** sitting senators resolved.
  Each roll's stored, inserted and unresolved rows add up to its 100 members.
  0 refused, 0 disagreements, 0 `stored_unreached`:

  | roll | queue | stored | to insert | unresolved |
  |---|---|---|---|---|
  | `senate-118-2-00339` | A | 86 | 11 | Mullin, Romney, Sinema |
  | `senate-118-1-00352` | A | 84 | 12 | Menendez, Mullin, Romney, Sinema |
  | `senate-117-2-00421` | A | 78 | 18 | Inhofe, Menendez, Romney, Sinema |
  | `senate-117-1-00500` | A | 78 | 18 | Inhofe, Menendez, Romney, Sinema |
  | `senate-119-1-00011` | B | 98 | 1 | Mullin |

- **The push.** `20261203001000_fix1483_vote_rolls_casts.sql` went in as
  class P through the gate.
  - The wait ran 05:16:38.025Z → `ok=true` at 05:18:08.315Z, with no blocked
    token.
  - The claim ran 05:18:12.301Z → 05:18:13.374Z (1.1 s).
  - Inside the claim: 0 `skipped` rows and 0 dispatcher ticks.
  - The read-back read `pipeline_state vote_rolls_casts {"enabled": true}; 0
    roll(s) stamped`.
  - Head `20261203001000`, 587.
- **Queue A at 05:13Z** held 1,368 rolls: 137 of the 119th, 585 of the 118th
  and 646 of the 117th. The pick reads the 119th first.

**Receipts (cc-363, prod at 04:59–05:07Z 12-05).**

- **22 runs since the merge** (07:01Z 12-03 → 03:41Z 12-05), every one
  `partial` / `done` and none `failed`. Every run carries the casts block,
  with the switch `on` and 100 of 100 sitting senators resolving. 17 read
  the Senate (stop `limit`); 5 started in the quiet span (stop `window`).
- **Read:** 340 rolls, 272 from queue A and 68 from queue B (16 + 4 a run).
  **Inserted: 2,919 rows**:
  - 117th: 846 on 47 rolls, 18 a roll;
  - 118th: 1,926 on 155 rolls, 11–13 a roll;
  - 119th: 147 on 138 rolls, 1–3 a roll.

  0 from stamps, 0 stamped complete, 0 refused, 0 disagreements. No touched
  roll stores more rows than its four counts.
- **Casts database time:** 184,774 ms over the 340 rolls read, **543 ms a
  roll**. cc-359 expected tens of ms. The 03:41Z 12-05 run's log reads
  445–517 ms on every roll, A and B alike.
- **`stored_unreached`: 32**, on four runs. That is the B2 STOP row, filed
  as FIX-1486:
  - Every one is **Darline Graham's row** (`842f162f`, elected, SC, seated
    2026). It holds Lindsey Graham's cast on 32 rolls of the 119th,
    `senate-119-1-00003` (2025-01-15) to `00132` (2025-03-14). The rows were
    stored 2026-11-14 21:12:57–21:13:00Z, by the nightly's `lastname:STATE`
    map.
  - On each roll the read resolved Lindsey Graham by his LIS id and inserted
    his cast on his own row. Mullin (S419, no row) left the one-row gap, so
    `insert_exceeds_gap` did not refuse it. Each roll now holds his cast
    twice, and its row count still equals the source's.
  - On `00003`, `00004` and `00006` the read also inserted Marco Rubio's
    cast.
- **Left at the read:** queue A 1,096 (117th 646, 118th 450, 119th 0) and
  queue B 801 (all 119th). Stamped: 47 / 155 / 138.
  - About 9 runs a day read the Senate, so queue A ends about 12-12.
  - Queue B, at 20 a run after that, ends about 12-15.
- **The Senate rows of `fix1466-read-shortfall.sql`** count detailed rolls
  only, so each set grew:
  - 117th: 4,512 of 4,700 on 47 rolls, 188 short (1,034 at cc-358);
  - 118th: 14,984 of 15,500 on 155, 516 short;
  - 119th: 92,802 of 93,888 on 939, 1,086 short.
- **The held senators' casts kept in the stamps** (rolls; casts as printed):
  - Mullin 293 (Nay 152, Yea 134, Not Voting 7);
  - Romney 202 (Nay 115, Yea 44, Not Voting 42, Guilty 1);
  - Sinema 202 (Yea 117, Nay 29, Not Voting 55, Guilty 1);
  - Menendez 98 (Yea 41, Nay 20, Not Voting 36, Guilty 1);
  - Inhofe 47 (Nay 32, Yea 13, Not Voting 1, Not Guilty 1).

  Loeffler (S405) appears in no stamp yet: her rolls are in the 117th's
  queue A.

**Receipts (cc-374, prod at 23:53Z 12-07; FIX-1483 recorded).** Read it:
`fix1483-read-senate-casts-runs.sql`, `fix1483-read-senate-casts.sql`,
`fix1483-read-stored-unreached.sql`, and for the stamps against `votes`,
`scripts/fix1486-read-day-after.sql` (i).

- **46 runs since the switch** (07:01Z 12-03 → 21:56Z 12-07), every one
  `partial` / `done`: 32 stopped at the limit and 14 in the quiet span. Each
  carries a casts block with `on` true.
- **Read:** queue A 512 rolls, queue B 128. 5,838 votes inserted: 117th 846
  on 47 rolls, 118th 4,806 on 395, 119th 186 on 198. 591 ms of casts
  database time a roll read. Refused 0, disagreements 0, `over_count` empty.
- **`stored_unreached` is 32, all from the four runs of 07:01Z 12-03 →
  06:01Z 12-04** (4, 10, 15, 3), every one Darline Graham's row (`842f162f`).
  No run since names one. None of the 32 has a `votes` row now.
- **Unresolved:** S236, S306, S401, S403, S419, five of the six held. S405 is
  still in the 117th's queue A.
- **Left:** queue A 856 (117th 646, 118th 210) and queue B 741 (119th).
  - Since cc-363's read (1,096 / 801), 15 runs read the Senate.
  - The weekend's landing holds cut 12-06 and 12-07 to five reading runs
    each.
  - At about 9 reading runs a weekday, queue A ends about 12-13, or 12-14 if
    the next weekend's holds cut it the same way.

#### One Senate key: the LIS id everywhere (FIX-948, cc-367)

Every writer that turns a Senate roll file's `<member>` into an official id
resolves it by the member's `<lis_member_id>`, through one key
(`packages/data/src/pipelines/congress/senate-key.ts`): the nightly's Senate
write (`votes.ts`), the re-read walker (`votes-reread.ts`) and this walker's
casts step. The key is §Senate casts by LIS id's D1: the two feeds map an LIS
id to a bioguide, the bioguide map maps it to the row, built once a run. Why it
mattered: the name map reads a slot's holder on the day of the RUN, not of the
roll. Graham / SC changed hands 2026-07-11 → 07-14, and both directions were
stored wrong (FIX-1486, §Out-of-term rows below).

- **The name map is the fallback, in two cases only.**
  - A `<member>` with no `<lis_member_id>`.
  - A run whose key could not be built: a feed GET failed after its retry,
    the two GETs passed their one 60 s bound (`SENATE_KEY_TIMEOUT_MS`), or
    fewer than 90 sitting senators resolve.

  Such a run resolves every Senate member by `lastname:STATE` over the sitting
  elected senators, as before cc-367, and says so on its sync row and log.
- **An LIS id that resolves to no row is unresolved.** It is counted and named
  with its id (`S419/mullin:OK`), and never tried by name. The nightly's
  short-roll refusal and member-map floor are unchanged.
- **The nightly** starts the two GETs right after its member maps pass their
  floor, so they run beside the bills and the House. It awaits them just before
  the Senate write, so a hung GET costs at most 60 s of the Senate half. The
  re-read walker loads the key only when a Senate roll is in its scope.
- **The sync row** (`congress_votes`, and `congress_votes_reread` when it read a
  Senate roll):
  - `senate_key` (`lis` or `name`), `senate_key_reason`, `senate_key_ms`;
  - `senate_sitting` (`{sitting, resolved, missing}`) and
    `senate_feeds_last_modified`;
  - `senate_resolved` (`{lis, name_no_lis, name_run}`, members);
  - `senate_unresolved` (`[{member, why, rolls}]`, at most 50) and
    `senate_unresolved_distinct`.

  The log prints `FIX-948: Senate key lis — …` or `⚠ FIX-948: Senate key name
  — …`, then every unresolved member with its reason.
- **The other sites that key a Senate member by name** read no file into an
  insert, and no job runs them. `fix1417-verdict-roll.ts` (FIX-1417, applied
  11-21) matched one roll's members to its stored rows. `move-stub-senate-votes.ts`
  (FIX-940) moved stub rows to their twin by surname.

**Receipts (cc-374, prod at 23:53Z 12-07; FIX-948 not recorded).** Read it:
`scripts/fix948-read-senate-key-rows.sql`.

- **Three nightlies ran on the key:** 12-05 21:06Z (`2e17f46f`), 12-06
  21:08Z (`0d5a9f9d`) and 12-07 21:07Z (`1444e9bb`).
  - Each `congress_votes` row reads `senate_key` `lis` with no reason, in
    221–324 ms.
  - `senate_sitting` is 100 of 100 with none missing, and
    `senate_unresolved` is empty.
  - Each log prints `FIX-948: Senate key lis — 329 LIS ids, 722 bioguide
    rows · sitting 100/100`, and no unresolved member.
- **None wrote a Senate roll.**
  - Each run's Senate step read `tail after roll 293: 0 new, past end at
    roll 296 (3 consecutive misses)`.
  - `senate_resolved` is 0 by every path (`lis`, `name_no_lis`, `name_run`).
  - The newest Senate roll is `senate-119-2-00293` (12-03), stored by the
    12-04 nightly, before the key landed.
  - So no member has resolved through the key in the nightly yet. FIX-948's
    receipt is the first nightly that writes a Senate roll.

**Receipts (cc-376, prod at 01:27:50Z 12-09; FIX-948 recorded).** Read it:
`scripts/fix948-read-senate-key-rows.sql`, the 12-08 nightly's log, and the
`senate-out-of-term` prod dry run.

- **The 12-08 nightly wrote the first Senate rolls on the key.** Its
  `congress_votes` row `5fddfffb` ran 21:06:37–21:07:04Z and is `complete`,
  with 300 inserted and 202 updated.
  - It reads `senate_key` `lis` in 498 ms, `senate_sitting` 100 of 100 with
    none missing, and `vote_rolls_written` 3.
  - `senate_resolved`: `lis` 300, `name_no_lis` 0, `name_run` 0.
    `senate_unresolved` is empty.
  - The log: `Senate session 2: tail after roll 293: 3 new, past end at roll
    299 (3 consecutive misses)`. Then `senate-119-2-00294`, `-00295` and
    `-00296` each print `inserted 100 votes`.
  - The rolls: 294 "On the Resolution" (12-07), 295 "On the Cloture Motion"
    and 296 "On the Nomination" (12-08). Each has 100 votes stored.
- **The three nightlies before it** (12-05, 12-06, 12-07) read as cc-374
  found them: `lis`, 100 of 100, no roll.
- **The `senate-out-of-term` dry run** (01:30:39–01:30:47Z 12-09) found
  205,628 pairs on 2,240 rolls and 122 officials. Its counts were
  `delete=0 move=0 edge=0`, with every hold 0. cc-374's had 203,373 pairs on
  2,237 rolls. The 2,255 more are the three rolls' 300 votes and the casts
  walker's 1,955 rows since.

#### Out-of-term rows (FIX-1486, cc-367)

`packages/data/src/scripts/senate-out-of-term.ts` lists the Senate votes stored
outside their member's Senate terms, in both directions. It repairs the ones it
can from a committed manifest.

- **Out of term (D5).** The feeds list no Senate term for the official's
  bioguide containing the roll's `vote_rolls.vote_date`, ends inclusive.
  Exactly one day outside a term is `edge`. No bioguide, or no Senate term in
  the feeds, is `hold_not_a_senator`. Both are listed and never written.
- **The right member (D6).** The feed member with a Senate term containing the
  date, in the same state, under the same `senateNameKey` as the row's
  official. The member's key is read from their `officials.last_name`, which is
  the name the name map keyed; the feed's `name.last` is read only when they
  have no row. The feed's is "Graham Nordone" for Darline Graham. Exactly one
  member, or `hold_no_right_member`.
- **The class (D7).** R is the right member's row. With no R, `hold_no_row`.
  If R holds the roll with the same vote, `delete` the wrong row; with another
  vote, `hold_casts_differ`. If R holds no row on the roll, `move` the wrong
  row's `official_id` to R.
- **The read.** The Senate (roll, official) pairs come from `vote_rolls`'
  Senate rows. A `LATERAL … OFFSET 0` probes `votes_roll_call_id_official_id_key`
  once a roll: an Index Only Scan, never a scan of `votes` (clone: 1,889 loops,
  163,050 rows, 790 ms). A roll with no `vote_date` is dated by its first
  stored vote, Eastern, and counted.
- **The manifest (D8)** carries `# format: senate-out-of-term/1`, `# db:`, both
  feeds' Last-Modified, `# counts:`, and every column of each row (`row_json`).
  So a deleted row can be put back:
  `INSERT INTO public.votes SELECT * FROM jsonb_populate_record(NULL::public.votes, '<row_json>'::jsonb)`.
  The inverse of a move is the same UPDATE with the ids swapped.
- **The apply (D9)** is refused before the FIX-950 claim when the manifest is
  missing, of another format, from another database, or, off the clone, not
  committed unedited (`git diff --quiet HEAD`). It runs in one transaction,
  with `SET LOCAL statement_timeout = '60s'`:
  - every write row is locked `FOR UPDATE` and re-read: the same id, official,
    roll and vote;
  - for a `delete`, R's row still holds the same vote; for a `move`, R still
    holds no row;
  - a miss is a named refusal, and the whole transaction rolls back.

  The DELETE and the UPDATE are each counted against the manifest. It writes
  `votes` only, and no sync row. The FIX-1422 triggers queue each old pair for
  the vote arm, and `votes_updated_at` puts each moved row past the arm's
  watermark. Nothing derived is run by hand.
- **The verify** is read-only. It checks that:
  - no `delete` row exists;
  - each `move` row sits on R with its vote;
  - no manifest roll holds both officials, or two rows for one;
  - a fresh plan holds no `delete` or `move`.

```
pnpm --filter @civitics/data data:senate-out-of-term -- --out <tsv>                    # dry run (local)
pnpm --filter @civitics/data data:senate-out-of-term -- --apply --manifest <tsv>
pnpm --filter @civitics/data data:senate-out-of-term -- --verify --manifest <tsv>
pnpm exec tsx --env-file=C:\Users\Craig\Documents\Civitics\App\.env.local.prod src/scripts/senate-out-of-term.ts --allow-prod --out ..\..\docs\audits\<date>-fix1486-senate-out-of-term-manifest.tsv   # prod, from a worktree's packages\data; --apply / --verify --manifest the same way
```

The clone rehearsal (cc-367 Item 4, 2026-12-05 07:21Z): 27 `move` (23 of
Darline Graham's July 2026 casts off Lindsey Graham's row, 4 of his May 2026
casts off hers), 0 `delete`, nothing else. The apply took 103 ms; `--verify`
held; a second dry run planned nothing. 17 old pairs were queued. `delete` was
rehearsed on a synthetic pair inside a rolled-back transaction: deleted 1, and
a second apply refused `the row is gone`.

**The prod apply (cc-367, on Craig's go).**

- **The manifest:**
  `docs/audits/2026-12-04-fix1486-senate-out-of-term-manifest.tsv`, built on
  prod at 07:56:39Z 12-05 and committed unedited (`7d5188f8`). It read 2,237
  Senate rolls and 200,878 pairs in a 2,138 ms wall. Every row is in the
  Graham / SC slot, with no hold and no `edge`:
  - `delete` 32: Lindsey Graham's 2025-01-15 → 03-14 casts on Darline Graham's
    row, his own row holding the same vote. These are cc-363's 32 rolls, 28 no
    and 4 yes, written 11-14 21:12:57–21:13:00Z.
  - `move` 269: his casts on her row, rolls 2025-04-04 → 2026-06-05 that his
    own row did not hold, moved to his row. They were written by:
    - the nightly's `congress_votes` phase on 11-09, 21:07:40–55Z (136);
    - the same phase on 11-14, 21:12:49Z–21:13:06Z (129), which also wrote
      the 32;
    - `congress_votes_reread` on 11-28, 09:17:38–44Z (4).

    The casts walker's queue B had not reached them yet; each would have been
    doubled.
  - `move` 23: her 2026-07-14 → 07-30 casts on his row, written by the
    nightlies of 07-15 → 07-31, moved to hers.
- **The apply.** Gate open at 09:05:07Z. The run was 09:05:13.8Z → 09:05:20.6Z
  under the FIX-950 claim; the transaction took 2,317 ms and committed
  09:05:20Z, deleting 32 and moving 292 with 0 refused. 96 old pairs were queued
  (82 on her row, 14 on his). No dispatcher tick and no `skipped` sync row fell
  inside the span.
- **The read-backs.** `--verify` held (324 read back, 0 failures), and a fresh
  plan wrote nothing. Her row holds 97 Senate votes, 2026-07-14 → 12-03; his
  holds 2,138, ending 2026-06-24. Each of the 32 rolls holds one row for him
  and none for her.
- **How to read FIX-1483's `stored_unreached` now.** The 32 stamps of 12-03 /
  12-04 still name `842f162f` (D12: the stamps keep what each read saw), and
  her row on those rolls is gone. A count of `stored_unreached` over the stamps
  still reads 32. Read each against `votes`: an unreached id with no row on
  the roll is settled. The 269 moved rolls now hold his row, so queue B
  inserts nothing for Graham there. The 23 July 2026 rolls hold hers, so
  S441 resolves to a stored row and leaves no `stored_unreached`.

**Receipts (cc-374, a day after the apply, prod at 23:54–23:58Z 12-07;
FIX-1486 recorded).** Read it: `scripts/fix1486-read-day-after.sql`.

- **The dry run** (23:57:51Z, `--out` to a scratch file) planned nothing. It
  read 203,373 pairs on 2,237 rolls in 994 ms, 122 officials with a Senate
  vote, and every class counted 0. The 2,495 pairs more than at the apply are
  the casts walker's inserts.
- **The stamps:** the 32 that name `842f162f` as `stored_unreached` have no
  `votes` row behind them.
- **The 32 `delete` rolls** each hold one row for Lindsey Graham (28 no,
  4 yes) and none for Darline Graham.
- **The queue:** no `vote_edge_stale_pairs` row for either Graham, and the
  queue is empty.
  - The vote arm ran five units since the apply: 12-05 12:55Z (759 rows,
    1.7 s), 12-06 07:27Z (242), 12-06 16:51Z (349), 12-07 09:59Z (85) and
    12-07 20:39Z (315).
  - Its watermark read 13:35:12Z 12-07.
- **The edges, by §The official → bill vote edge's rule:** her row counts 48
  proposals and holds 48 vote edges; his counts 935 and holds 935. There is no
  difference either way, and no edge whose type, strength or deciding vote
  differs from the rule.
- **Now:** her row holds 97 Senate votes (2026-07-14 → 12-03) and his holds
  2,138 (2021-01-20 → 2026-06-24), as after the apply. Her newest is
  `senate-119-2-00293`, written by the 12-04 nightly.

### The votes re-read walker (FIX-1466)

The nightly never re-reads a roll it has stored. So a roll written with a
short member map stays short with no error. From about 2026-04-24 to 06-09
the map was built from the first 1,000 `officials` rows (FIX-545 fixed the
read). That cut 154 House rolls of the 119th and four Senate rolls, and the
117th–118th House backfill of 04-29 dropped 43 / 35 sitting members whole
(cc-341). The walker (`packages/data/src/pipelines/congress/votes-reread.ts`,
`data:votes-reread`, pipeline `congress_votes_reread`) repairs a roll from its
own file:

Since cc-367 this walker resolves a Senate cast by LIS id, as the nightly and
the vote-rolls walker do (FIX-948, §One Senate key above). It falls back to
`lastname:STATE` over sitting senators only for a member with no id, or for a
whole run whose key could not be built, and its sync row says which
(`senate_key`). Before cc-367 it resolved every Senate cast by name, so the
Senate's former members came only through the vote-rolls walker's casts
(FIX-1483).

- **What it inserts.** It fetches each roll's file from its stored
  `source_url`, then parses and resolves it with the nightly's parser and
  `buildOfficialMaps` (under the nightly's floor). A member with no stored row
  gets one by `INSERT … ON CONFLICT (roll_call_id, official_id) DO NOTHING`.
  The cast comes from the file. Every roll-level field is copied from the
  roll's stored rows: proposal, date, question, session, chamber, URL and the
  metadata's roll keys. A roll re-pointed since keeps its proposal. The
  `primary_source*` columns come from the parent proposal.
- **What it never does.** It never updates or deletes a stored row. A stored
  cast that differs from the file is counted and named on the sync row
  (`disagreement_rolls`). A roll is skipped and named (`skipped`) when any of
  these holds: its rows sit on two proposals; they disagree on a roll field;
  the file carries a cast `mapVote` does not know; it would insert more rows
  than the file's members minus its stored rows; or its casts differ on more
  than 1 % of its members. A member with no `officials` row (FIX-1464) is
  counted in `unmatched_top`. The former-members backfill will run this
  walker again once their rows exist.
- **Scope.** `--manifest <tsv>` (the first column), `--only-ids a,b`, or
  `--chamber house` (every stored House roll) / `senate` (the rolls of every
  Congress the nightly lists, §The turn of a Congress, whose stored yes + no
  are under 90 % of `vote_rolls`' yea + nay).
- **Stops.** It stops between rolls on `--limit`, `--max-minutes` and a held
  supervised session. Each roll is one transaction. House GETs are 750 ms
  apart. senate.gov gets `SENATE_PACE_MS` and the vote-rolls walker's quiet
  span. A 403 / 429 still blocked after 30 s and 120 s stops that host, and so
  do three fetch failures in a row.
- **Resume.** Each run's `data_sync_log` row carries `metadata.done`, the
  rolls it finished, range-encoded (`{"2025-house-###": "3-295"}`), refreshed
  every minute. A later run of the same pass leaves every finished roll out;
  `--refetch` ignores the cursor. Re-running a finished scope under the same
  pass reads nothing.
- **A named pass (FIX-1481, cc-352).** `--pass <name>` (lower-case letters,
  digits and hyphens, up to 40) gives a run the cursor of that pass: the union
  of `done` over this pipeline's rows whose `metadata.pass` is the name. With
  no `--pass`, the cursor is the rows that carry no `pass` key, which is every
  row before cc-352. So a scope one pass finished can be read again under a
  new name, and that pass resumes from its own rows.
  - The pass is on the row no later than its first `done`: the heartbeat's
    one UPDATE writes both, and so does the closing metadata. A run killed at
    any instant leaves no `done`, or a `done` beside its pass.
  - `--refetch` with `--pass` is refused (exit 2), as are a bad name and a
    missing value.
  - The scope line names the pass: `scope: 2560 roll(s); 30 finished by an
    earlier run of pass former-members; 2530 to read`.
  - `votes-reread.yml` takes it as the optional `pass` input, passed as
    `--pass` only when set.
- **The former members' House pass** ran on Craig's go on 12-03 (cc-358,
  below): `gh workflow run votes-reread.yml -f chamber=house -f max_minutes=45
  -f pass=former-members`. cc-341's Write 2 finished every stored House roll on
  prod under the pass-less cursor, so only a named pass reads them again. On
  the clone (cc-352), the first 30 House rolls of 2021 took 172 rows a roll
  (5,168: 4,264 to 143 officials carrying `former_member_promotion`, 904 to
  31 others), at 288 ms of database time a roll.

```powershell
# local — the .env.local in force must point at Docker
pnpm --filter @civitics/data data:votes-reread -- --dry-run --manifest ../../docs/audits/2026-11-28-short-rolls-manifest.tsv --limit 5
pnpm --filter @civitics/data data:votes-reread -- --apply --chamber house --limit 100
pnpm --filter @civitics/data data:votes-reread -- --dry-run --chamber house --pass former-members --limit 30
# prod from the terminal (the PRIMARY checkout's packages/data; session:held free)
pnpm exec tsx --env-file=../../.env.local.prod src/pipelines/congress/votes-reread.ts --apply --allow-prod --manifest ../../docs/audits/2026-11-28-short-rolls-manifest.tsv --max-minutes 4
# prod on a runner: workflow_dispatch only, no registry row, run by hand
gh workflow run votes-reread.yml -f chamber=house -f max_minutes=45
```

```powershell
node scripts/db-query.mjs --prod --timeout 15s "SELECT status, started_at, completed_at, rows_inserted, rows_failed, metadata->>'pass' AS pass, metadata->>'done_count' AS done, metadata->>'rolls_read' AS read, metadata->>'rolls_changed' AS changed, metadata->>'stop' AS stop, metadata->>'remaining' AS remaining, metadata->>'db_ms_per_roll' AS db_ms_a_roll, metadata->>'unmatched_distinct' AS unmatched FROM public.data_sync_log WHERE pipeline = 'congress_votes_reread' ORDER BY started_at DESC LIMIT 3"
```

**What it cost prod (cc-341, 2026-11-28).**

- **Write 1**, from the terminal, on the manifest: 158 rolls and 19,334 rows
  in 235 s, at 419 ms of database time a roll (median 237, max 7.9 s).
- **Write 2**, `votes-reread.yml`, on the House: run `46131421412` ran 45 min
  and stopped at `max_minutes` with 411 rolls left; run `46135166352` took
  8.4 min. Together 2,420 rolls and 69,852 rows, at 315 and 248 ms a roll.
- **Throughout:** no retry, no fetch failure, no skipped roll, no cast
  disagreement. load1 stayed at or under 0.8 and io% at or under 34.9.

**Undo.** A run's rows are the rows of its rolls whose `created_at` falls
inside its sync row's `started_at`–`completed_at`, and `rows_inserted` counts
them. Removing them is a delete by that predicate. Write it as a file and run
it only on Craig's word. The `votes` delete triggers queue each pair for the
vote arm (FIX-1422).

**The nightly no longer stores a short roll (FIX-1467).** The member maps have
a floor: under 400 House bioguides or 90 senators, the votes phase throws
before it writes anything. In every Congress it lists, a roll that resolves
under 97 % of its recorded votes is not stored. It is named `short_roll` on
the `congress_votes` row (`short_rolls`), counted in `rows_failed`, and
fetched again the next night; a Senate one never enters the FIX-1407 unstored
record. The backfill path (`CONGRESS_OVERRIDE`) keeps the floor only, unless it
names the sitting Congress.

**Receipts (cc-353, prod at 00:18Z 12-02).** These were read with
`scripts/fix1466-read-shortfall.sql` (the audit's Read 5 on its index-only
walk, `--timeout 60s`, 5.6 s) and `scripts/fix1466-read-vote-arm.sql`.

| House | rolls | official casts | stored | shortfall | the audit's (11-28) | median stored |
|---|---|---|---|---|---|---|
| 117th | 913 | 393,142 | 266,309 | 126,833 | 156,512 | 293 |
| 118th | 979 | 425,633 | 357,099 | 68,534 | 108,694 | 365 |
| 119th | 686 | 296,582 | 294,160 | 2,422 | 21,589 on 682 | 429 |

- **The shortfall fell by Write 2's rows.** The 117th and 118th fell by
  exactly Write 2's 29,679 and 40,160. The 119th's four new rolls store all
  their casts.
- **No roll is short or over.** No 119th House roll stores under 90 % of its
  casts, and no House roll stores more than its source counts.
- **Steny Hoyer** (`e3cc18ef-131d-424b-aa6f-18d7057de207`) holds a vote on
  every roll: 913 in the 117th, 979 in the 118th and 686 in the 119th.
- **The vote arm has taken Write 1 and Write 2.** Its one real unit since
  11-28 08:30Z ran at 11:53:00Z 11-29 (cycle 11:25Z): 79.1 s, 60,913 rows,
  no backoff, not cancelled. Two gated arms followed, at 20:17Z 11-30 and
  10:59Z 12-01.
  - **The watermark** is `2026-11-28T10:34:24.0136Z`, written 11:53:00Z
    11-29.
  - Write 2's second run closed its sync row 41 s after the watermark
    (10:35:05Z). None of its 13 rows is above the watermark: the first
    `votes` row above it is the 12-01 nightly's, at 21:07:56Z.
  - Above the watermark wait 1,932 rows, the nightly's six new rolls.
    `vote_edge_stale_pairs` is empty.
- **The arm's rate.** That unit took about 89,100 rows of Write 1 and 2 in
  79.1 s: about 0.9 s a thousand vote rows, or 1.3 s a thousand edges. At
  that rate, the former members' House pass (about 197,800 rows) is one unit
  of about 3 minutes.

**The former members' House pass (cc-358, prod 2026-12-03).** The pass ran as
two runs of `votes-reread.yml` with `pass=former-members`. Its scope was every
stored House roll: 2,583, none finished by the pass before it. The second run
left the first run's rolls out.

| run (sync row / GHA) | span (12-03) | rolls read / changed | rows inserted | db ms a roll (slowest statement) | stop / remaining |
|---|---|---|---|---|---|
| `4b23d023` / `47030545623` | 03:49:41.093–04:34:45.511Z | 2,166 / 2,166 | 188,654 | 177 (2,505) | `max_minutes` / 417 |
| `1318c126` / `47036457702` | 04:36:37.410–04:45:25.078Z | 417 / 191 | 571 | 214 (212) | `done` / 0 |

- **Both runs:** 0 skipped, 0 cast disagreements, 0 failures, `rows_failed`
  0, and no retry or fetch failure. Database time a roll counts the stored
  read and the insert. The slowest statement is one of the two, which is why
  run 2's figure exceeds its maximum.
- **The ring, 03:49Z–04:56Z:** max load1 0.86 (04:32Z), max io 11.8 % at
  8.4 MB/s (04:26Z), swap at or under 531 MB. No sample was at 90 % io or
  more. Run 2 and the ten minutes after it (to 04:56Z) peaked at load1 0.34
  and io 1.9 %.
- **Who gained.** All 189,225 rows went to the 158 officials carrying
  `former_member_promotion` (`scripts/fix1481-read-house-pass.sql`). By
  Congress: 117th 122,200, 118th 64,618, 119th 2,407. The most went to Tony
  Gonzales (2,357), Eric Swalwell (2,355), and Marjorie Taylor Greene and Doug
  LaMalfa (2,249 each).
- **Still unmatched:** 8 members, all FIX-1464's held, with no `officials`
  row. By the rolls they are missing from: Waltz `W000823` 1,907, Bishop
  `B001311` 1,892, Chavez-DeRemer `C001135` 979, Molinaro `M001221` 979, Long
  `L000576` 913, Maloney `M001185` 913, Mullin `M001190` 913, Haaland
  `H001080` 68.
- **The shortfall** (`scripts/fix1466-read-shortfall.sql`), 03:44Z → 04:46Z:

  | House | rolls | before | after | fell by | the pass inserted |
  |---|---|---|---|---|---|
  | 117th | 913 | 126,833 | 4,633 | 122,200 | 122,200 |
  | 118th | 979 | 68,534 | 3,916 | 64,618 | 64,618 |
  | 119th | 691 | 2,422 | 15 | 2,407 | 2,407 |

  What is left is the held members' rolls, exactly. In the 117th:
  5 × 913 + Haaland's 68. In the 118th: 4 × 979 (Waltz, Bishop,
  Chavez-DeRemer, Molinaro). In the 119th: Waltz's 15 rolls of January 2025.
  No House roll stores more than its source.
- **The resume.** A dry run of the pass afterwards reads `scope: 2583
  roll(s); 2583 finished by an earlier run of pass former-members; 0 to
  read`.
- **The vote arm** had not run on the pass at 04:46:54Z. Its watermark was
  still `2026-12-02T06:06:18.882Z`, and 191,790 rows waited above it: the
  12-02 nightly's 2,565 and the pass's 189,225. At the arm's rate this is one
  unit of about 3 minutes, on its first ungated vote cycle.

**Deleting a run's rows** (only on Craig's word, written as a file first).
The two runs' rows are exactly the House rows created inside their spans:
`fix1481-read-house-pass.sql` counted 188,654 and 571, equal to
`rows_inserted`. Walk `votes_updated_at` from the run's start:

```sql
DELETE FROM public.votes v
 USING public.data_sync_log l
 WHERE l.id IN ('4b23d023-6d2c-482a-b9e3-eea3affbec7a', '1318c126-d560-4d4b-95d2-e9d32839811e')
   AND v.updated_at >= l.started_at
   AND v.created_at BETWEEN l.started_at AND l.completed_at
   AND v.chamber = 'House';
```

**Receipts (cc-363, prod at 05:01Z 12-05; FIX-1466 recorded).**

- **The vote arm took the pass in one unit:** 06:47:00Z 12-03 (cycle
  06:47:00Z), 92.3 s, 96,587 rows, 0.9556 s a thousand. It set no backoff and
  was not cancelled. It ran 2 h after the pass's last insert, on the old body.
  - The vote units after it: 21:23Z 12-03, 6.0 s, 2,324 rows; 12:47Z 12-04,
    5.1 s, 2,001 rows; 03:25Z 12-05, 1.7 s, 952 rows.
  - The 03:25Z unit was the first on cc-360's body. Cosponsors and
    appointments were gated in it.
- **The watermark** is `2026-12-05T01:36:54.75Z`, written 03:25:00Z 12-05.
  Above it wait 230 rows: the 03:41Z 12-05 vote-rolls run's Senate inserts.
  `vote_edge_stale_pairs` is empty.
- **The pass's rows still sum to 189,225** (188,654 + 571), all on the 158
  promoted officials.
- **`votes`' stats:** the last autoanalyze is still 04:28:20Z 12-03, during
  run 1. `n_ins_since_vacuum` 196,807, `n_dead_tup` 6,327,
  `n_mod_since_analyze` 14,191. The last vacuum ran 02:59Z 12-02, and the
  last autovacuum 11-25.
- **The House shortfall is unchanged:** 4,633 / 3,916 / 15. The 119th now
  has 694 rolls; the nightly's three new rolls store all their casts. No House
  roll stores more than its source. Hoyer holds 913 / 979 / 694.

**The held members' House pass (cc-428, prod 2026-12-17).** The pass ran on
Craig's second go, after the held members' apply (§Former members' rows,
"Applied 2026-12-17"), as two runs of `votes-reread.yml` with
`pass=held-members`. Its scope was every stored House roll: 2,610, none
finished by the pass before it. The second run left the first run's rolls
out.

| run (sync row / GHA) | span (12-17) | rolls read / changed | rows inserted | db ms a roll (slowest statement) | stop / remaining |
|---|---|---|---|---|---|
| `108eeee7` / `49947607624` | 01:07:03.474–01:52:25.673Z | 1,545 / 1,545 | 7,161 | 630 (643) | `max_minutes` / 1,065 |
| `5b451f29` / `49954522778` | 01:53:44.246–02:14:35.696Z | 1,065 / 362 | 1,403 | 118 (2,123) | `done` / 0 |

- **Both runs:** 0 skipped, 0 cast disagreements, 0 failures, `rows_failed`
  0, and no retry or fetch failure. `unmatched_distinct` 0 on both.
- **Database time a roll.** It was 630 ms in run 1, against cc-358's 177,
  with about 4.6 rows a roll against 87. Every roll that run read changed,
  and its slowest statement was 643 ms. Run 2's 118 ms average includes one
  statement of 2,123 ms. Both are under the 2 s line.
- **The ring, 01:06Z–02:14Z:** run 1 max load1 0.8 and max io 5.1 % at
  12.2 MB/s (01:32Z); run 2 max load1 0.67 and io 7.0 % at 18.5 MB/s
  (02:02Z). Swap stayed at or under 528 MB, and MemAvailable at or over
  291 MB. No sample was at 90 % io or more.
- **Who gained.** All 8,564 rows went to the eight House members the
  former-members pass left unmatched, each exactly cc-358's count: Waltz
  1,907, Bishop 1,892, Chavez-DeRemer 979, Molinaro 979, Long 913, Maloney
  913, Mullin 913, Haaland 68. No other official gained a row. By Congress:
  117th 4,633, 118th 3,916, 119th 15, which is cc-358's remaining shortfall
  exactly.
- **The vote arm** takes the rows above its watermark at its next ungated
  vote cycle.

### The Votes tab's read (FIX-1482)

The officials page's Votes tab reads `public.official_votes_page` through
`GET /api/officials/[id]/votes` (cc-355; root `CLAUDE.md` §votes). That is one
official's record, 50 a call, or at most 500 examined under a filter. The route
is in the `graph` rate bucket (60 a minute), and a 200 is edge-cached for
300 s. A call reaches the database only when the edge has no copy, and the
page's first 100 votes come from `get_official_page`, not from this read.

**Read its day:** `scripts/fix1482-read-route-day.sql`
(`--prod --timeout 30s --file`). It reads every `pg_stat_statements` entry
whose text names the function: role, calls, mean / max / stddev, rows,
buffers, and the entry's `stats_since`. Its 57014s live in `postgres_logs`:

```
pnpm --filter @civitics/data data:census:cancellations:prod -- --by query --like official_votes_page --start <iso> --end <iso>
```

That command takes at most 24 h a window.

**Receipts (cc-363, prod at 05:02Z 12-05; FIX-1482 recorded).**

- **6 calls through the route** since the push (02:57:20Z 12-03). Each was
  `anon` through PostgREST's `pgrst_source`, in three entries first seen
  03:09:07–03:09:26Z 12-03 (Craig's look). Means were 6.2–11.6 ms, the
  slowest 13.82 ms, with 2 blocks read.
- **Every entry naming the function is under 1,500 ms.** The largest is
  1,077 ms, a cc-355 hand read. cc-355's cold `EXPLAIN ANALYZE` read
  526.84 ms.
- The statistics were last reset 2026-10-25 13:25Z (`dealloc` 0), so the
  whole span is on record.
- **No 57014 names the function.** The census ran in three windows,
  02:57:20Z 12-03 → 05:02:30Z 12-05. A control read of the middle day, with
  no filter, counted 72 cancellations, none of them this read.

### The Bills tab's read (FIX-1512)

A member's page (a row with a bioguide in `source_ids.congress_gov`, sitting
or former; never a candidate) has a Bills tab beside Votes (cc-414). It lists
the measures the member sponsored, then the ones they cosponsored, as they are
on record here. It reads `GET /api/officials/[id]/bills`, which makes PostgREST
reads on the public client. There is no function, index or migration. The
route is in the `graph` rate bucket (60 a minute), and a 200 is edge-cached
for 300 s, as the votes route's is.

| view | answers | bound |
|---|---|---|
| `?view=summary` | per Congress from the 117th to the sitting one: sponsored, cosponsored (withdrawn excluded) and withdrawn counts | one sponsored read of ≤ 1,000 rows; the cosponsored rows 1,000 a request, at most 10 requests; `capped` says when either stopped |
| `?view=sponsored[&congress=n]` | every sponsored measure, newest introduced first | ≤ 1,000 rows; `capped` when reached |
| `?view=cosponsored[&congress=n][&after=…]` | 50 rows a call, newest `date_added` first (no date last), withdrawn rows marked | 50; `next` is the cursor `<date_added>_<row id>` (or `none_<id>`) |

Every other parameter, a repeated one, a Congress outside 117 to the sitting
one, `congress` on the summary, `after` off the cosponsored view, or an id
that is not a uuid is a 400 before any read (`parseBillsQuery`,
`apps/civitics/src/lib/official-bills.ts`). The sitting Congress comes from
the date: January 3 of an odd year opens one. No literal names the newest.

- **The reads.** Sponsored rows come from `bill_details` by
  `shadow_bill_details_primary_sponsor`, with the proposal embedded.
  Cosponsored rows come from `proposal_cosponsors` by
  `proposal_cosponsors_official_id`, with the proposal and its
  `bill_details` embedded. A Congress filters the embedded
  `bill_details.congress_number`. The summary makes the same reads with only
  the Congress column, so its counts equal the lists' lengths. cc-414's
  clone plans used each official index, then pkey probes into `proposals` and
  `bill_details`, and showed no sequential scan.
- **Calls on open.** The tab asks for the summary, the sponsored list and the
  first 50 cosponsored rows together, when it is first opened. A Congress
  picked asks for the two lists again. "Load more" asks for the next 50.
- **What "on record here" is.** The tab prints: "Bills and resolutions that
  came to a recorded vote in the House or Senate from the 117th Congress
  (2021) on, and the bills and joint resolutions read from Congress.gov's
  lists of recently updated measures." That comes from the votes path: it
  mints a proposal for every measure a roll names
  (`votes.ts`, `votes-backfill.ts` 117 → 119). Its Step 1 reads the 50 most
  recently updated hr, s, hjres and sjres of the run's Congress, nightly for
  the sitting one and once in each backfilled one. On the clone at cc-414,
  the 117th held 1,037 measures, 176 with no recorded vote; the 118th held
  869, 179 with none; and the 119th held 5,088, 4,398 with none.
- **Why there is no "N of M"** (Craig's ruling B1, 2026-12-12). Congress.gov's
  counts cover a member's whole career; ours begin at the 117th. So the tab
  gives counts by Congress and links the member's own page,
  `https://www.congress.gov/member/<bioguide>`, for the full record.
- **A held member** (FIX-1464's 13) has no officials row, so no tab. Their
  sponsor line and cosponsor rows wait in the bill-details stamp, and fill
  when their row lands (cc-363: 25 measures with no sponsor, 333 short of
  cosponsors).

**Read its day:** filter `pg_stat_statements` to `pgrst_source` entries whose
text names `primary_sponsor_id` or `proposal_cosponsors`. The route's labels
in the app log are `officials:bills-*`.

### Recency Guards

Pipelines check when they last ran and refuse to re-run too soon:

| Pipeline | Minimum gap | Override |
|----------|------------|---------|
| `data:ai-summaries` | 2 hours | `-- --force` |
| `data:tag-ai` | 2 hours | `-- --force` |

### After Running Pipelines

```sql
-- Check recent runs and their status
SELECT pipeline, started_at, completed_at, rows_inserted, rows_updated, status
FROM data_sync_log
ORDER BY started_at DESC
LIMIT 20;

-- Check estimated egress
SELECT * FROM platform_usage WHERE service = 'supabase' ORDER BY recorded_at DESC LIMIT 5;
```

Monitor Supabase dashboard if egress is near limits: `supabase.com/dashboard/project/xsazcoxinpgttgquwvuf`

### The page caches and the sitemap's officials set (FIX-1520)

Four stores serve pages from a snapshot:

| store | read by | refresher | which rows it holds |
|---|---|---|---|
| `jurisdiction_page_cache` | a jurisdiction's page, by PK (`lookupJurisdictionCache`); `get_jurisdiction_page`; the sitemap's jurisdictions and districts; the empty-leaf noindex on jurisdiction and district pages | `refresh_jurisdiction_page_cache()` | active, and a country or state, or holding an active official, an active institution, a proposal, an active child or a meeting |
| `agency_page_cache` | `get_agency_page` | `refresh_agency_page_cache()` | active agencies |
| `gb_page_cache` | `get_gb_page` | `refresh_gb_page_cache()` | active governing bodies |
| `official_content_ids` | `get_sitemap_official_ids` (the sitemap's officials) | `refresh_official_content_ids()` | officials active or of tier `former` that `official_is_content_bearing` (FIX-1523): a vote, money received, or an edge the site shows (FIX-1577) |

The three caches upsert and never delete a row. A page with no row is read
live (`get_*_page_live`). `official_content_ids` is one statement: the ids
that left are deleted, the ones that joined inserted, the rest stamped.

**The daily owns them since 03:17Z 2026-12-27 (cc-504,
`20261227002000_fix1520_daily_refreshes_page_stores.sql`).**
`refresh_derived_mvs('daily')` runs the four refreshers after
`rebuild_all_primary_sources` and before the prunes, each its own unit with
its own COMMIT, so one that fails does not take the others with it. The
refreshers themselves did not change. Body `1779de0b…` → `c79ebb6c…`, 13 units
→ 17; `fix1520-daily-page-stores.test.ts` pins it.

| unit | the clone's daily, 02:51Z 12-27 | prod's first, 06:03Z 12-27 | rows on prod after it |
|---|---|---|---|
| `refresh_jurisdiction_page_cache` | 3.3 s | 35.0 s | 62 |
| `refresh_agency_page_cache` | 2.3 s | 5.7 s | 140 |
| `refresh_gb_page_cache` | 1.2 s | 2.8 s | 476 (420 before) |
| `refresh_official_content_ids` | 4.0 s | 13.0 s | 18,521 (18,135 before) |
| the whole daily | 177.6 s | 223.2 s, 17 of 17 | |

Prod's three dailies before it took 172 to 180 s. The band the slot was given
is 525 s. One `gb_page_cache` row keeps its June stamp on both databases: its
body is inactive, so no refresh covers it, and the caches never delete.

**The sitemap's officials drop to about 14,492 at the 06:03Z daily of
2026-12-28** (FIX-1577, `20261227004000`, on prod since 23:42Z 12-27). Until
then `official_is_content_bearing` counted the LittleSis edges the site
withholds, and 4,030 of the 18,521 officials had an empty page. Those pages
carry `noindex` now. So does a justice's page: a judge has no vote, no money and
no shown edge.

- **Nobody runs these by hand on a schedule.** After a load or an untie, the
  next 06:03Z daily brings the pages up to date.
- **Out of turn**, when a page should not wait for the morning:
  `scripts/fix1520-refresh-jurisdiction-pages.sql`,
  `fix1520-refresh-agency-pages.sql`, `fix1522-refresh-gb-pages.sql` and
  `fix1523-refresh-sitemap-officials.sql`, each as its header says.
- **To read it:** `scripts/fix1520-read-daily-page-stores.sql`
  (`--timeout 30s`): the last three dailies by unit, the four stores' stamps
  and counts, the live md5s.
- **To undo it:** `scripts/fix1520-revert-daily-page-stores.sql`, through the
  gate, as its header says.

**Before that, from 2026-06-28, nothing scheduled refreshed them.** Their only
callers were the post-steps of
`packages/data/src/scripts/rebuild-entity-connections.ts`. That script has been
break-glass (`workflow_dispatch` only) since FIX-688 moved the rebuild
into pg_cron on 2026-06-28, and the in-database rebuild calls none of the
four. What follows is that record, by date. Every row in a store carried the
same `refreshed_at`, and none of those instants was the end of a script run: the script's last three runs were
06-21 (failed), 06-24 (complete) and 06-28 10:28Z (failed).

On prod at 04:07:46Z 12-16 (cc-425):

| store | rows | `refreshed_at`, every row |
|---|---|---|
| `jurisdiction_page_cache` | 62 | 2026-06-27 10:02:41Z |
| `agency_page_cache` | 121 | 2026-06-28 00:21:41Z |
| `gb_page_cache` | 418 | 2026-06-28 00:21:55Z |
| `official_content_ids` | 9,494 | 2026-06-28 03:15:47Z |

What is out of date there:

- The 62 pages list 2,910 officials: 14 have no row now and 220 are no
  longer active, on 44 pages.
- New Mexico's and Puerto Rico's county lists still hold the names FIX-1510
  corrected.
- 799 of `official_content_ids`' ids are no longer active.
- 19 active agencies and 2 active governing bodies have no cache row, so
  their pages are read live. 1 cached governing body is no longer active.

**The clone's walls** (cc-425: one transaction, rolled back, in the
post-steps' order):

| refresher | wall | rows | shared blocks read |
|---|---|---|---|
| jurisdiction | 8.2 s | 62 | 28,397 |
| agency | 8.0 s | 130 | 8,289 |
| gb | 36.6 s | 419 | 5,405,375 |
| official content ids | 8.0 s | 16,580 (7,795 added, 722 removed) | 10,523 |

A wall on the clone is a floor for prod.

Read the stores with:

```bash
node scripts/db-query.mjs --prod --timeout 20s --file scripts/page-stores-read-freshness.sql
```

`EXPLAIN` it first. On prod at 12-16 its cost was 9,937. The fix, either a
scheduled owner or pages that read live, waits on Craig's ruling (FIX-1520).

**Rehearsed on prod, not written (cc-429).** A rehearsal file reads what its
refresher would write, by calling the same live function over the same rows,
and writes nothing:

```bash
node scripts/db-query.mjs --prod --timeout 300s --file scripts/fix1520-rehearse-jurisdiction-pages.sql
node scripts/db-query.mjs --prod --timeout 300s --file scripts/fix1520-rehearse-agency-pages.sql
```

The jurisdiction store, on prod at 05:30:50Z and 05:31:48Z 12-17:

- 62 target rows, as on the clone: 0 to add, 62 to rewrite, 0 unchanged.
- Rows that change, by key: officials 60, activity 39, proposals 37,
  institutions 4, children 3, meetings 3, spending 1.
- New Mexico's 148 children and Puerto Rico's 78 come out clean. The 2,800
  officials the pages would list are all active.
- Walls: 48.4 s cold, then 13.3 s. The clone's was 3.4 s.

Craig gave the go at 05:42Z, but the write never started. The ring read at
06:43:12Z held a 90.4 % io sample at 06:36:22Z, from `rule-taggers-daily`.
That dispatcher unit is scheduled `30 6 * * *` and ran 06:33:00–06:37:00Z.
cc-429's own STOP row counted any sample of 90 % or more in the last 3 h, so
it stayed closed until about 09:36Z. That 3 h lookback is not the gate's:
`prod_op_gate` (d) reads `io_saturated` (a streak of `io_samples` busy
samples, which class P remembers 10 min) and `io_throttled` (to its own
instant), and one sample at 90 % is neither (§The `io:` rung).

The agency store was not rehearsed on prod. Both refreshes are still owed. Each
runs as one guarded transaction under the gate:
`scripts/fix1520-refresh-jurisdiction-pages.sql` and
`scripts/fix1520-refresh-agency-pages.sql`.

**First refresh on prod (cc-432).** Both stores on 12-18, each with one gated
call of its write file, on Craig's go, run as the files landed in cc-429:

| | jurisdiction | agency |
|---|---|---|
| prod rehearsal | 01:33:09Z, wall 28.8 s | 01:59:06Z, wall 8.3 s (its first) |
| rehearsal: target / add / rewrite | 62 / 0 / 62 | 140 / 19 / 121 |
| gate wait | 238.1 s (01:48:46–01:52:44Z), blocked by `d:cron-job-budget-watchdog` | none, open at the first poll (02:19:49Z) |
| claim | 01:52:52.230–01:53:34.223Z, 42.0 s | 02:19:57.890–02:20:10.760Z, 12.9 s |
| the transaction's `now()` | 01:52:55.934Z | 02:20:01.448Z |
| refresher | 34.8 s | 6.5 s |
| read-back | 62 rows; 0 added; 62 changed | 121 → 140 rows; 19 added; 121 changed |
| ticks / `skipped` rows in the claim | 51924 at 01:53:00Z, `nothing_due` / none | none / none |
| table bytes, before → after | 1,359,872 → 2,711,552 | 450,560 → 1,671,168 |

The earlier walls were: jurisdiction 48.4 s cold and then 13.3 s on prod
(cc-429), and 3.4 s on the clone; agency 1.6 s on the clone. Each guard
held, and the VACUUM (ANALYZE) of each store left 0 dead tuples. The ring's
largest io sample during the two calls was 20.3 % (01:54:22Z, the
jurisdiction write).

Afterwards (B2 at 01:53:41Z and 02:20:15Z):
- The 62 pages list 2,800 officials, and none is missing or inactive. Before,
  they listed 2,910: 14 with no row and 221 inactive, on 45 pages.
- New Mexico's 148 children and Puerto Rico's 78 hold no U+00C3.
- Every active agency has a row.

Craig loaded the four places twice each, and all four read right on the
second load. That is FIX-1510's receipt. `gb_page_cache` and
`official_content_ids` still hold June's rows (below), and nothing schedules
a refresh of any store.

**Two refreshers are not to be run before their FIXes.** Craig's ruling of
12-16 refreshes the jurisdiction and agency stores (above) and holds the
other two:

- **`refresh_gb_page_cache()`, not before FIX-1522.** `get_gb_page_live` takes
  `recent_votes` from `get_institution_recent_votes(p_id, 10)`, which picks
  `'Senate'` or `'House'` from the body's type alone. So every state and
  territory chamber lists Congress's roll calls. On prod at 04:03Z 12-17,
  57 `legislature_upper` and 57 `legislature_lower` rows held recent votes. Two
  of them are Congress, so 112 are not. Alabama State Senate's first listed
  vote is PN 930-3 of 06-24. A refresh would write today's Congress votes into
  the same 114 rows. The repair is ruling 2a: only the U.S. House and Senate
  get recent votes, read from `vote_rolls`. It is built and held (cc-433,
  below).
- **`refresh_official_content_ids()`, not before FIX-1523.** It keeps
  `o.is_active AND official_is_content_bearing(o.id)`, and every adopted former
  member is `former` and inactive (R3′). On prod at 04:03Z 12-17 the set held
  9,494 ids, by tier and `is_active`:

  | tier / is_active | ids |
  |---|---|
  | candidate / true | 6,012 |
  | elected / true | 2,678 |
  | elected / false | 604 |
  | former / false | 167 |
  | candidate / false | 32 |
  | former / true | 1 |

  197 officials are former, inactive and carry a bioguide; 167 of them are in
  the set and a refresh drops all 167. The repair is ruling 3a: the sitemap
  lists former members with a record, and inactive elected and candidate rows
  leave. It is built and held (cc-433, below).

The read: `scripts/fix1520-read-gb-votes-and-sitemap-set.sql` (`--timeout 20s`).
Its third statement holds the `/jurisdictions` list's two plans as `anon`
(FIX-1524).

**FIX-1522 and FIX-1523, built and held (cc-433).** Both repairs were held
files until cc-436 moved them into the migrations and pushed them (below). The
page change is deployed.

- `supabase/migrations/20261219001000_fix1522_recent_votes_congress_only.sql` (held until cc-436) replaces
  `get_institution_recent_votes` by DROP and CREATE: `6035440931d48c07…` →
  `5d0e6b5c85548aa7…`.
  - Rows come only for a `legislature_upper` or `legislature_lower` body whose
    jurisdiction's type is `country`. That is the U.S. House and Senate.
  - A row is one roll in `vote_rolls`, the newest 10, with the source's own
    result, requirement, title and `yea` / `nay` / `present` / `not_voting`.
    A NULL stays NULL. The measure comes from the roll's stored `votes` rows.
  - There is no count from stored rows, no `party_line` and no `unanimous`.
  - A roll the source dates only (a Senate session-list row) sorts at midnight
    Eastern of its `vote_date`. That keeps `get_gb_page_live`'s own
    `ORDER BY voted_at` in day order, and `get_gb_page_live` is not edited.
  - Revert: `scripts/fix1522-revert-recent-votes.sql`.
- `supabase/migrations/20261219002000_fix1523_sitemap_officials_former_members.sql` (held until cc-436) replaces
  `refresh_official_content_ids`' body: `27c2ddff3c9cfc3e…` →
  `63a10ad30c0777f1…`.
  - The set is `(o.is_active OR o.tier = 'former') AND
    official_is_content_bearing(o.id)`.
  - There is no TRUNCATE. One statement deletes the ids that left, inserts
    the ids that joined and stamps the rest. A reader never waits on it and
    never sees an empty set.
  - Revert: `scripts/fix1523-revert-sitemap-officials.sql`.
- The page (`apps/civitics/src/lib/institution-recent-votes.ts`, deployed by
  cc-433) prints a `recent_votes` entry only when it carries a `roll_call_id`.
  It uses the bill page's words (`vote-rolls.ts`): the source's result, and the
  official count only when `yea` and `nay` are both held. It has no
  Passed / Failed of its own and no Unanimous / Party-line / Bipartisan mark.
  Every row in prod's `gb_page_cache` is June's old shape. So from the deploy
  no chamber shows Recent Votes, the U.S. House and Senate included, until
  the push and a gb refresh.

Four refresh files, in cc-429's shape:

| | rehearsal (read-only) | write (one guarded transaction, then `VACUUM (ANALYZE)`) |
|---|---|---|
| gb | `scripts/fix1522-rehearse-gb-pages.sql` | `scripts/fix1522-refresh-gb-pages.sql`: it RAISEs unless exactly the Congress chambers hold recent votes, every entry carries a `roll_call_id`, and every active body is stamped |
| sitemap set | `scripts/fix1523-rehearse-sitemap-officials.sql` | `scripts/fix1523-refresh-sitemap-officials.sql`: it RAISEs unless no inactive `elected` or `candidate` id is in the set, every content-bearing `former` id is, and the set is not empty |

Each file pins the new md5s and prints `pins_hold`. Each write file RAISEs
before calling its refresher when a pin does not hold.

On the clone at 04:42Z 12-18, after each held file was applied twice (the
second apply was a no-op each time):

| | rehearsal | write's read-back |
|---|---|---|
| gb: target / add / rewrite / unchanged | 419 / 2 / 136 / 281 | 419 returned; 2 added, 136 changed, 282 the same (281 + the one inactive body's row) |
| gb: rows whose `recent_votes` changes | 114, 112 of them to `[]` | 114 |
| gb: bodies holding recent votes | `legislature_lower` / `country` 1, `legislature_upper` / `country` 1 | U.S. House 10, U.S. Senate 10 |
| gb: wall | 1.24 s (cc-425's old-body read: 36.6 s) | refresher 0.88 s |
| set: before → after | 9,507 → 17,973 | 9,507 → 17,973 (returned 17,973) |
| set: stays / joins / leaves | 8,949 / 9,024 / 558 | the same |
| set: former members with a bioguide (193) in it | 165 → 191 | 165 → 191 |
| set: wall | 0.80 s | refresher 1.23 s |

The set by tier on the clone, before → after: candidate active 6,047 → 8,377;
elected active 2,804 → 8,088; former inactive 165 → 1,394; former active
1 → 114; elected inactive 474 → 0; candidate inactive 16 → 0. 1,203 of the
1,394 former members carry no bioguide. They are former council members
(Seattle 132, Austin 41), former federal judges (104) and former PLUM
appointees. The sitemap lists 17,765 pages for the 17,973 ids (FIX-1488
lists a linked row's page row once).

A state chamber's call of the new function reads `governing_bodies` and
`jurisdictions` by key and never `vote_rolls` or `votes`. Alabama State
Senate on the clone, in buffers:

| body | first call in a session | warm call |
|---|---|---|
| old | 65,255 | 63,076 to 65,255, 294 ms |
| new | 2,266 (catalog loading) | 54 |

The U.S. Senate's call is 368 buffers, 5.7 ms. `vote_rolls` has only its
primary key, so a Congress call seq-scans it (221 buffers of the Senate
call's 368). An index on
`(chamber, COALESCE(voted_at, vote_date::timestamp AT TIME ZONE
'America/New_York') DESC, …)` would make it an index read. None is added.

**FIX-1522 and FIX-1523, pushed and refreshed (cc-436).** Both files are
migrations, both bodies are live on prod, and both stores were refreshed on
Craig's go, asked at 03:48Z 12-19.

- **The push.** One class-P push of
  `20261219001000_fix1522_recent_votes_congress_only.sql` then
  `20261219002000_fix1523_sitemap_officials_former_members.sql`. The gate
  opened in 0.3 s (03:47:14.424Z → 03:47:14.728Z 12-19, one poll, no blocked
  token). The claim ran 03:47:19.368Z → 03:47:20.519Z (1.2 s), with no
  `data_sync_log` row and no dispatcher tick inside it. The NOTICEs read
  `get_institution_recent_votes` `5d0e6b5c85548aa7…` (the old body
  `6035440931d48c07…` dropped first) and `refresh_official_content_ids`
  `63a10ad30c0777f1…`. The ACLs are as they were. Head `20261219002000` / 606.
- **Each store**, rehearsed at once after the push, then written under the
  gate:

  | | gb | sitemap set |
  |---|---|---|
  | rehearsal | 03:47:50Z, wall 4.815 s | 03:48:03Z, wall 10.759 s |
  | write: gate wait | 0.2 s (03:50:48.446Z → 03:50:48.655Z) | 0.2 s (03:51:27.850Z → 03:51:28.059Z) |
  | write: claim | 03:50:53.369Z → 03:51:03.283Z (9.9 s) | 03:51:32.898Z → 03:51:51.591Z (18.7 s) |
  | write: committed (`now()`) | 03:50:58.934Z | 03:51:38.562Z |
  | write: refresher wall | 3.621 s | 11.948 s |
  | inside the claim | no sync row; tick 52803 (`nothing_due`, 03:51:00.577Z) | no sync row, no tick |
  | counts, rehearsal = write | target 419; 418 → 420 rows (2 added); 124 payloads changed, 294 the same (293 + the one inactive body's row); `recent_votes` changed on 114 rows | 9,494 → 18,153; stays 8,698, joins 9,455, leaves 796 |
  | after `VACUUM (ANALYZE)` | 420 live, 0 dead | 18,153 live, 0 dead |

- **Recent votes on prod.** Before the refresh, 114 rows held them (2 Congress,
  112 not), with 1,140 entries carrying no `roll_call_id`. After it, only the
  U.S. House and the U.S. Senate hold them, 10 each, and every entry is a roll.
  The newest listed rolls are `2026-house-380` (HR 8730, 12-17 15:55Z, Passed,
  405–7, the clerk's file) and `senate-119-2-00320` (PN 1429-7, cloture, 12-18
  18:50Z, Cloture Motion Agreed to, 52–47, the LIS roll). Prod's `vote_rolls`
  holds no undated roll in either chamber (House 2,626, Senate 2,264), so no
  undated roll sits above a listed one. Alabama State Senate's row holds `[]`.
  Craig's look at the three pages (cc-433's URLs): all three as expected.
- **The sitemap's set on prod**, by tier and `is_active`, before → after:

  | tier / is_active | before | after | joins | leaves |
  |---|---|---|---|---|
  | candidate / true | 6,012 | 9,025 | 3,156 | 143 |
  | elected / true | 2,678 | 7,611 | 4,950 | 17 |
  | former / false | 167 | 1,468 | 1,301 | 0 |
  | former / true | 1 | 49 | 48 | 0 |
  | elected / false | 604 | 0 | 0 | 604 |
  | candidate / false | 32 | 0 | 0 | 32 |

  The sitemap's limit is 25,000. `get_sitemap_official_ids` now lists 18,094
  pages for the 18,153 ids (9,341 before). Former members with a bioguide:
  197, of whom 167 were in the set and all 197 are now. 1,271 former, inactive
  ids carry no bioguide: 177 council members, 104 federal judges and 990 with
  no governing body (former appointees: senior advisors 55, special assistants
  28, …). The old set held none of them.
- **Owed:** after the sitemap's next regeneration (`revalidate` 24 h), Craig's
  look at `https://www.civitics.com/sitemap.xml` holding
  `https://www.civitics.com/officials/91755869-7989-4306-9639-cfaa41a0df8b`
  (Abigail Doerr, a former council member with no bioguide, so not in the old
  set).
- R1, the read before and after: `scripts/fix1522-fix1523-read-push.sql`
  (`--timeout 30s`). Neither store had a scheduled owner then; the daily is
  theirs since cc-504. With comments
  stripped, no cron job, registry row or routine names a store or a
  refresher. `promote_candidate_to_elected` names `official_content_ids` in a
  comment only.

### Four held files, one push (FIX-1589, FIX-1580, FIX-1603 with FIX-1604, FIX-1563)

Three functions and two rows, built by cc-543 and cc-544 and rehearsed on the
clone in transactions that were rolled back. Nothing of them is on prod, and
nothing of them is a migration yet.

| file in `supabase/held/` | what it replaces or writes | what changes | when |
|---|---|---|---|
| `fix1589_search_source_is_the_rows_own.sql` | `rebuild_entity_search_index` `534ce69e…` → `3f5085be…` | a proposal's source in the search is its own, not congress.gov | after the next 06:03Z daily |
| `fix1580_path_finder_skips_marked_rows.sql` | `find_entity_path` `2c0ebee7…` → `bf4c6a47…` | a city employee who never sat on a council is no end and no step of a path | at once |
| `fix1603_body_page_newest_bills_first.sql` | `get_gb_page_live` `11d841b1…` → `3dcf8a9d…` | a body's active bills newest first, undated last; its closed bills by the day of their own last action, which the page prints, with vetoed, overridden and tabled ones among them | after the next 06:03Z daily |
| `fix1563_illinois_monthly_slot.sql` | one `job_registry` row, `state-campaign-il`, and one `rollup_watch_overrides` row, `state_campaign_il` | the catalog and the canary know Illinois's monthly run. **Neither row starts it** | at once |

The daily is `refresh_derived_mvs('daily')`, which rebuilds the index and the
page stores.

**The order:**

1. **Read prod's three md5s. Neither cc-543 nor cc-544 did.** Each must be the
   old one above: the file's guard refuses any other, and the whole push with it.
   On a miss, leave that file held and build it again on prod's body. The two
   rows must be absent.

   ```sql
   SELECT proname, md5(prosrc) FROM pg_proc WHERE proname IN
     ('rebuild_entity_search_index', 'find_entity_path', 'get_gb_page_live');
   SELECT (SELECT count(*) FROM job_registry WHERE job = 'state-campaign-il') AS job,
          (SELECT count(*) FROM rollup_watch_overrides WHERE pipeline = 'state_campaign_il') AS watch;
   ```
2. **Read the before.** The sources as stored and as they will be, then the first
   bill of each list for the House, the Senate, San Francisco's Board and
   Seattle's council:

   ```sql
   SELECT primary_source, count(*) FROM entity_search_index WHERE kind = 'proposal' GROUP BY 1 ORDER BY 2 DESC;
   SELECT primary_source, count(*) FROM proposals GROUP BY 1 ORDER BY 2 DESC;
   SELECT g.name, c.refreshed_at, c.payload->'active_proposals'->0->>'introduced_at' AS first_active_day,
          c.payload->'recent_proposals'->0->'bill_details'->>'bill_number' AS first_closed,
          c.payload->'recent_proposals'->0->>'last_action_at' AS its_day
     FROM gb_page_cache c JOIN governing_bodies g ON g.id = c.gb_id
    WHERE g.id IN ('6dc41b0b-98c9-4d06-9148-cc911b67b718', '14ed162d-19c6-436a-8991-f4506c48de4a',
                   '7c0574f7-c5de-4d38-aa02-49093a7e1ee0', 'abc33268-c461-4993-be27-1cb678a5a0c7');
   ```

   `its_day` is empty until the new function has written the page. A
   `primary_source` the first file does not name is stored as no source. The
   clone has none. **The path finder is not read on prod:** it makes temporary
   tables, which a read-only session refuses. Its proof there is its md5, and
   what it answers is cc-543's clone test.
3. **Move the files, one `git mv` each, names kept.** The four go to
   `supabase/migrations/` under one date, their reverts to `scripts/`. The four
   tests written with them find a file in either place.
4. **Move the pins with them,** in the same commit:
   - `packages/data/src/__tests__/search-index-former-members.test.ts`: `LIVE`
     and `LIVE_MD5` name FIX-1589's file.
   - `fix1488-switch.test.ts`: its `rebuild_entity_search_index` pin, and the
     same md5 in `scripts/fix1488-switch-on.sql`.
   - `search-index-person-rows.test.ts`: both clone cases run FIX-1589's revert
     before FIX-1558's, whose guard refuses the new body.
   - `lib/proof-gate.ts`: the two paths under `fix1589 rebuild`.
   - `scripts/fix1522-refresh-gb-pages.sql` and `fix1522-rehearse-gb-pages.sql`
     pin `get_gb_page_live`: both stop on the new body until their md5 moves.
   - `packages/data/src/scripts/canary-gha-dispatch.test.ts`: its clone case lists
     the eight stems of the registry. The ninth is
     `["state-campaign-il", "at 0 16 5 * *", "slot", 745]`, after `platform-snapshot`.

   `pnpm check:job-registry` reads the fourth file's row with no problem and two
   warnings: no live row until the nightly's next snapshot, and nothing that
   starts it until step 7.
5. **Apply to the clone and run the data tests with it,** then one class-P push
   through the gate. The dry run lists these four files and no other.
6. **Read the after.** At once: the three md5s, the two counts of step 1, which
   are 1 and 1, and what the canary will judge Illinois by, which is 744 h from
   `override`, 1,116 and 1,860:

   ```sql
   SELECT x->>'cadence_hours', x->>'cadence_source', x->>'report_after_hours', x->>'escalate_after_hours'
     FROM jsonb_array_elements(list_scheduled_rollup_pipelines()->'pipelines') x WHERE x->>'pipeline' = 'state_campaign_il';
   ```

   After the 06:03Z daily: step 2's reads again. Each chamber's first day is its
   newest bill's, and every `its_day` is filled.
7. **Last, what starts the monthly run,** in a commit of its own, because the run
   writes to prod. In `apps/civitics/vercel.json`:

   ```json
   { "path": "/api/cron/gha-dispatch/state-campaign-il", "schedule": "0 16 5 * *" }
   ```

   With it change: the case in `apps/civitics/src/lib/gha-dispatch.test.ts` that
   holds the file to no such line; the comments that say nothing starts the run,
   in `gha-dispatch.ts` and in the workflow's header; the route's header, which
   lists its stems; §Vercel crons below, and step 5 of §State campaign money. Once
   the deployment is Ready, the next 5th at 16:00Z runs. Read it by
   `gh run list --workflow state-campaign-il.yml -L 3`, `pipeline_state`'s
   `gha_dispatch_state-campaign-il`, and the run's `data_sync_log` row.

**The way back** is each file's own revert (`<name>_revert.sql`), through the
gate; they do not depend on each other. An older revert of the same function
runs after it: FIX-1558's, FIX-1496's, FIX-1488's and FIX-1478's after
FIX-1589's, and `scripts/fix1477-revert-withheld-edges-sql.sql`, which FIX-1471
needs, after FIX-1580's. **The fourth file's revert deletes its two rows and does
not stop the run.** Taking the line out of `vercel.json` does, so do that first.
`scripts/state-campaign-il-switch-off.sql` stops what a run writes.

**What the clone says.** 81,552 proposals change their source and no other column
of the index moves. Twenty pairs, warm, keep their path, and their median goes
from 57.5 ms to 57.2 ms. The House's page, the Senate's, and those of Seattle's
council, Austin's and San Francisco's Board answer within 1 ms of before. The
first closed bill of each, before and after:

| body | today | after |
|---|---|---|
| House | HJRES 131, 2025-12-11 | HR 6644, 2026-07-11 |
| Senate | S 284, 2025-12-26 | S 603, 2026-09-25 |
| San Francisco's Board | 110513, 2011-05-17 | 181149, 2018-12-04 |
| Seattle's council | IRC 544, 2026-12-15 | the same |
| Austin's council | no closed bill | the same |

### Jurisdiction names in the row (FIX-1524, cc-441, cc-443)

**Why a name was out of line.** `jurisdictions.boundary_geometry` and
`centroid` are STORAGE MAIN (PostGIS's default); `name`, `short_name` and
`metadata` were EXTENDED. When a row passes about 2 kB the toaster moves every
EXTENDED value over 24 bytes out of line before it touches a MAIN one, so a
row written with a large boundary shed its name into the TOAST table the
boundaries fill (537 MB on the clone), and then shed the boundary anyway. The
/jurisdictions list under All filters and sorts on the name, so it read the
TOAST table for every row (cc-429: 8,398 ms on prod as `anon`, q=Mayag,
against the page's 3 s bound).

**Why `metadata` joined (cc-443).** The same boundary pushed `metadata` out:
7,249 values, every district but one. `query_districts` reads `metadata ->>`
in its WHERE, its select list and its ORDER BY over every district row, and
each `->>` fetches an out-of-line value again. `metadata` is small
(`pg_column_size` 155–390 bytes on districts, 5 on counties; every value a
jsonb object). Repaired later on its own, it would rewrite the same 7,249 rows
a second time. In the same UPDATE, prod's rows are rewritten once.

**The fix**, built and held in `supabase/held/` by cc-441 and cc-443, moved
into `supabase/migrations/` by cc-447 (one `git mv` each, the SQL from
`BEGIN;` on unchanged):

1. `20261220001000_fix1524_1_jurisdiction_names_storage_main.sql` — `name`, `short_name` and
   `metadata` SET STORAGE MAIN, in one ALTER TABLE. Catalog only, ACCESS
   EXCLUSIVE for milliseconds under `lock_timeout 5s`. Under MAIN a value
   stays in the row unless the row would still pass about 8 kB with the
   boundary out.
2. `20261220002000_fix1524_2_jurisdiction_names_back_in_row.sql` — one UPDATE of the rows
   whose name, short name or `metadata` has a TOAST chunk id:
   `name = name || ''`, `short_name = short_name || ''`,
   `metadata = metadata::text::jsonb` (the text round trip, not `|| '{}'`,
   which changes a value that is not an object), with
   `jurisdictions_updated_at` disabled around it in the same transaction.
   RAISEs unless 0, 0 and 0 are left out of line and the md5 of id / name /
   short_name / updated_at / `metadata::text`, `max(updated_at)`, the row
   count and the trigger are as before. A second apply rewrites 0.

Revert: `scripts/fix1524-revert-names-storage.sql` (all three columns back to
EXTENDED; it moves no row). The test is
`packages/data/src/__tests__/fix1524-names-in-row.test.ts`. The reads:
`scripts/fix1524-read-names-storage.sql` (R1: storages, out-of-line counts of
every varlena column, `metadata`'s sizes, the WAL position, the update and
statio counters, the heap's pages; pointers only, no TOAST value),
`scripts/fix1524-explain-list.sql` (R2: the /jurisdictions list as `anon`),
`scripts/fix1524-explain-districts.sql` (R3: `query_districts` as `anon` for
voting-divergence's PA lower call, `/api/districts?state=PA`, the district
page's `p_id` call, and its filter alone).

**`updated_at` does not move.** The values are the same, so nothing changed. A
fired trigger would stamp 7,274 rows with the push's instant, and
`rebuild_entity_search_index` copies `jr.updated_at` into a jurisdiction's
`activity_at`: 7,274 districts would read as active on the night of the push.
`session_replication_role` is superuser-only; `DISABLE TRIGGER` is the
owner's (`postgres`), takes SHARE ROW EXCLUSIVE (writers wait, readers do not)
and rolls back with its transaction.

**The clone, rewritten twice.** cc-441 applied the two-column files (names
7,274 → 0); cc-443 applied the three-column files over that (`metadata` 7,249
→ 0, names already 0). Prod holds names and `metadata` out of line together
and is rewritten once.

cc-441 Item 4 (07:23–07:24Z 12-19, warm, as `anon`):

| read | before | after |
|---|---|---|
| names / short names out of line | 7,274 / 4 | 0 / 0 |
| All, q=Mayag | 60,060 buffers, 80 ms | 4,493 buffers, 42 ms |
| All, no search | 70,938 buffers, 46 ms | 4,484 buffers, 8.5 ms |
| Civic set, q=Mayag | 60,022 buffers, 76 ms (seq scan: the clone had no statistics) | 446 buffers, 11 ms (`jurisdictions_type`) |
| heap | 899 pages (7.2 MB) | 2,240 pages (18 MB) |

File 2 then: 7,274 rows, 0.71 s; its rolled-back rehearsal under
`EXPLAIN (ANALYZE, BUFFERS, WAL)`: 677 ms, shared hit 334,770 / read 2,385 /
dirtied 3,044 / written 669, WAL 12.0 MB. 559 of the 7,274 updates were HOT.
`VACUUM (ANALYZE)` after it: 3.7 s.

cc-443 Item 4 (20:18–20:20Z 12-19, warm, as `anon`; second runs):

| read | before | after |
|---|---|---|
| `metadata` out of line | 7,249 | 0 |
| R3 voting-divergence, PA lower (203 rows) | 84,399 buffers, 325 ms | 3,806 buffers, 279 ms |
| R3 `/api/districts?state=PA` (270 rows) | 66,899 buffers, 539 ms | 3,638 buffers, 516 ms |
| R3 district page, `p_id` (PA House 100) | 1,264 buffers, 7.2 ms | 1,375 buffers, 7.7 ms |
| R3 the filter alone, PA lower | 60,292 buffers, 37.0 ms | 1,351 buffers, 3.6 ms |
| R2 All, q=Mayag / no search / Civic set | 4,493 / 4,484 / 464 buffers | 4,485 / 4,476 / 446 buffers |
| heap | 2,240 pages | 2,236 pages |

The per-state calls' milliseconds barely move: on the warm clone they are the
boundaries' simplification and GeoJSON, which file 2 does not touch. Their
buffers are what fall: the `metadata` fetches were the TOAST reads, and on
prod, where cc-429 read the TOAST table from disk, those were reads.

File 2 this time: 7,249 rows in 2.85 s (the whole psql call); across it R1's
WAL position moved 60.1 MB (cluster-wide, so an upper bound: six local cron
jobs are active), `n_tup_upd` +7,249 and `n_tup_hot_upd` +0, the statio row
`idx_blks_hit` +129,972 / `heap_blks_hit` +62,221 / `toast_blks_hit` +37,585 /
`toast_blks_read` +3,273. No update was HOT: two unique indexes are built on
`metadata ->> …` (`jurisdictions_district_geoid_chamber_unique`,
`jurisdictions_derived_district_unique`), so a new `metadata` datum counts as
a changed indexed column and every rewritten row writes every index. The WAL
is five times cc-441's rehearsal's 12.0 MB (which wrote 1 full-page image):
since the clone's restart at 19:12:56Z the cluster had written 68.9 MB of WAL
and 8,679 full-page images (`pg_stat_wal`), file 2's 60.1 MB most of it, so
most of file 2's WAL is full-page images of the heap, index and TOAST pages it
touched first after a checkpoint, not row data (inferred, not separated with
`pg_waldump`). Prod pays the same for whichever pages its last checkpoint
left clean. File 2 again: 0 rows,
0.21 s. `VACUUM (ANALYZE)`: 1.58 s. With `metadata` back in the row, 24 rows
passed the MAIN limit and their boundaries went out instead (boundaries out of
line 9,751 → 9,775, in the row 794 → 770).

**The heap.** A non-HOT update writes the new version on a page with room,
else at the end; a plain vacuum returns only empty pages at the end. cc-441's
rewrite found no room on the clone's dense 899 pages and appended: 2,240
pages, 221 of them the rolled-back rehearsal's. cc-443's found the space
cc-441's vacuum had freed and filled it: pages 0–1,007 now hold 8,155 of the
10,548 rows, pages 1,568–2,235 hold 71 rows on 48 pages, and the file stays
2,236 pages because three rows sit at page 2,128 or later. So each scan
still reads about 2,236 pages. **Prod's one rewrite, inferred, not measured:**
if prod's heap is as dense as the clone's was (899 pages) it appends like
cc-441's did. cc-441 inferred about 2,020 pages for names alone without the
rehearsal; `metadata` in the row adds about 165 bytes to each of some 6,500
small rows (about 15 to a page in cc-441's tail), about 130 pages. So about
2,150 pages, against the clone's 2,236 after two rewrites. R1 on prod reads
the heap's pages before and after; no rehearsal, since a rolled-back one
appends its versions ahead of the real run (cc-441: 221 pages).

**Who reads `metadata` over a scan.** In `apps/`, nothing directly: every
read is by id or a short id list. `query_districts` does, on three paths:
voting-divergence (`createAdminClient`, `service_role`, 51 per-state calls,
no timeout of its own), `/api/districts` (`createServerClient`, `anon`; no
caller in `apps/`), and the district page (`createPublicClient`, `anon`,
`withDbTimeout` 3,000 ms, by `p_id`). On the clone `anon`'s
`statement_timeout` is 3 s, `authenticated`'s 8 s, `service_role` sets none
(the `authenticator` login's 8 s holds). Writers and pipelines that scan it:
`derive_nh_floterials`, `link_officials_to_districts`,
`link_federal_reps_to_districts`, `upsert_district_jurisdiction` (by parent
and chamber), the boundary backfill (`metadata->>floterial`), and the
district-map bake and SLD-link scripts.

**Before the push, R1 on prod must read:** storage `name` / `short_name` /
`metadata` `x` and `boundary_geometry` `m`; names out of line near 7,274
(districts, counties, a territory), short names a few, `metadata` near 7,249
(districts) and `rows_to_rewrite` their union; `metadata_size.max` (390 bytes
on the clone) and `over_2000` 0 (a value near 2 kB would not stay in a row
with a large boundary); `out_of_line_other` (the clone: one `timezone`,
Indiana's, which file 2 does not touch); the trigger `O`; `max(updated_at)`
to compare after; `vacuum_owners` empty; the heap's pages, `n_tup_upd` /
`n_tup_hot_upd` and `wal_lsn`, to read the rewrite's size after.

**Pushed (cc-447), 00:47:13Z 12-21.** One class-P push of both files through
`session:wait-for-gate:prod` (gate wait 0.3 s, 00:47:07.611Z → 00:47:07.954Z;
claim 00:47:12.633Z → 00:47:23.959Z = 11.3 s; 1 poll, no blocked token; no
dispatcher tick and no `skipped` row inside it). Prod's head 20261219004000 /
608 → 20261220002000 / 610. The landing hold (to 05:44:55Z) was printed and
held nothing.

- File 1: 0.07 s. `[fix1524_1] storage: name m, short_name m, metadata m,
  boundary_geometry m`.
- File 2: 10.3 s (the clone: 2.85 s warm; Cowork's estimate 15–40 s).
  `[fix1524] rows rewritten 7274; names out of line 7274 → 0; short names 4 →
  0; metadata 7249 → 0; updated_at unmoved`.
- `VACUUM (ANALYZE)`, gated (wait 0.3 s; claim 00:49:05.100Z → 00:49:18.419Z
  = 13.3 s, including db-query's 5 s abort window; no tick or `skipped` row
  inside it): 7.5 s. Autovacuum had already vacuumed and analyzed the heap at
  00:48:11Z / 00:48:15Z (7,292 dead tuples passed its threshold); the
  TOAST relation's 14,528 dead chunks were this vacuum's (00:49:15Z).

R1 on prod (R1a 00:38:23Z, R1b 00:47:31Z at once after the push, R1c
00:49:24Z after the vacuum):

| read | R1a | R1b | R1c |
|---|---|---|---|
| storage `name` / `short_name` / `metadata` | x / x / x | m / m / m | m / m / m |
| names / short names / `metadata` out of line | 7,274 / 4 / 7,249 | 0 / 0 / 0 | 0 / 0 / 0 |
| `rows_to_rewrite` | 7,274 (7,249 districts, 24 counties, 1 territory) | 0 | 0 |
| boundaries out of line / in the row | 9,745 / 800 | 9,775 / 770 | 9,775 / 770 |
| heap | 1,476 pages | 1,774 pages | 1,774 pages |
| `n_tup_upd` / `n_tup_hot_upd` | 34 / 16 | 7,308 / 26 | 7,308 / 26 |
| dead tuples, heap / TOAST | 32 / 1 | 7,292 / 14,528 | 0 / 0 |
| trigger `jurisdictions_updated_at` | O | O | O |
| `max(updated_at)` | 2026-12-15 05:17:38.531252Z | the same | the same |

So 10 of the 7,274 updates were HOT (the clone: 0; the two unique indexes on
`metadata ->> …`). `updated_at` was read unmoved three ways: file 2's own
md5 of every row's id / name / short_name / `updated_at` / `metadata::text`
and its `max(updated_at)` before and after (it RAISEs otherwise), and R1b's
and R1c's `max(updated_at)` equal to R1a's. Prod's heap was 1,476 pages, not
the clone's dense 899, and the rewrite filled room it already had: +298
pages, not the ~2,150 inferred above. WAL across R1a → R1b, 125.0 MB, is
cluster-wide over 9 minutes and includes R2a's and R3a's reads, so it is an
upper bound (the clone's file 2: 60.1 MB). With `metadata` in the row, 30
rows passed the MAIN limit and their boundaries went out instead (TOAST
+245,760 bytes).

R2 (the /jurisdictions list) and R3 (`query_districts`) on prod as `anon`,
before (00:38:37Z / 00:38:56Z) and after the vacuum (00:49:32Z / 00:49:44Z),
buffers as hit + read from disk:

| read | before | after |
|---|---|---|
| R2 All, q=Mayag | 6,909 ms, 54,220 + 6,961 | 55.2 ms, 3,530 + 22 |
| R2 All, no search | 78.7 ms, 71,900 + 0 | 12.7 ms, 3,548 + 0 |
| R2 Civic set, q=Mayag | 25.2 ms, 657 + 9 | 21.6 ms, 433 + 9 |
| R3 voting-divergence, PA lower (203 rows) | 833.6 ms, 84,495 + 651 | 607.3 ms, 2,129 + 624 |
| R3 `/api/districts?state=PA` (270 rows) | 964.7 ms, 68,552 + 535 | 860.9 ms, 2,946 + 552 |
| R3 district page, `p_id` (PA House 100) | 16.0 ms, 1,279 + 5 | 15.3 ms, 1,214 + 5 |
| R3 the filter alone, PA lower | 61.1 ms, 60,306 + 0 | 4.9 ms, 1,197 + 0 |

The All search went from 6,909 ms to 55 ms, against the page's 3,000 ms bound.
What is left in R3's per-state calls is the boundaries' reads and
simplification, which file 2 does not touch. No box-health sample in the
run reached 90 % io: 9.1 % over the push, 6.4 % over the vacuum and the
after-reads. Craig loaded `/jurisdictions?type=all&q=Mayag` and
`/jurisdictions?type=all` twice each: both as expected.

Owed: a day on, R1 and R2 on prod (out-of-line counts still 0 after a night
of the table's writers; the All search as `anon` under 3,000 ms). No cron job
or `job_registry` row writes the table; its writers are the hand-run
`data:districts` (`upsert_district_jurisdiction`, `derive_nh_floterials`)
and the boundary backfill (`backfill_jurisdiction_boundary`,
`upsert_county_jurisdiction`). Prod's last write before the push was at
05:17:38Z 12-15.

**A day on (cc-452).** Read on prod at 01:18:42–01:19:21Z 2026-12-23, two days
after the push; R2 ran before anything else in the run read the table.
FIX-1524's day-on line is recorded on it.

- **R1.** Storage `m` / `m` / `m`. Names, short names and `metadata` out of
  line 0 / 0 / 0, and `rows_to_rewrite` 0. The heap is 1,774 pages, with
  `n_tup_upd` 7,308 and `max(updated_at)` 05:17:38Z 12-15, all as R1c left
  them. So no row has been updated since the push: this shows the
  rewrite held, not what a write does to it.
- **R2, as `anon`**, buffers as hit + read from disk:

  | read | first run | second run |
  |---|---|---|
  | All, q=Mayag | **1,053.1 ms**, 1,786 + 1,769 | 54.7 ms, 3,548 + 0 |
  | All, no search | 12.7 ms, 3,552 + 0 | 12.4 ms, 3,548 + 0 |
  | Civic set, q=Mayag | 24.9 ms, 433 + 9 | 16.9 ms, 434 + 8 |

  The first run read nearly the whole heap from disk (1,769 of 1,774 pages)
  and stayed under the page's 3,000 ms bound. Before the push the same search
  took 6,909 ms.

### The Senate roll walk (FIX-1324, FIX-1372, FIX-1407, FIX-1408)

`data:congress`'s votes step (Step 4 of `packages/data/src/pipelines/congress/votes.ts`,
in the nightly's fec phase) fetches Senate LIS XML one roll per GET from
`www.senate.gov`. senate.gov serves a few dozen GETs a night and then answers
403 (Akamai; FIX-1372, open). The walk is built around that:

- **New rolls first.** The current session is walked first. Per session, pass A
  starts above the frontier (the highest roll stored or known) and stops 3
  non-roll bodies past the end; pass B then fills the gaps below the frontier,
  where a non-roll body is a hole, not the end.
- **403 / 429 is "blocked", not "no such roll".** Wait 30 s and retry the same
  roll, then 120 s and retry. If it is still blocked it counts as `blocked`.
  Three blocked rolls end the session with `blocked ×3`. A block never counts as
  a miss and never closes a tail. The House walk still counts a 403 as a miss.
- **Paced.** 1.5 s plus 0–0.5 s jitter between Senate GETs. The User-Agent is
  Node's default on purpose: FIX-1407 measures volume and order alone, and
  identity headers are the next lever.
- **Which bill a roll lands on** (`senateBillRef()` in `votes.ts`). First
  `<document>`: a measure type plus its number, or a `PN` nomination. An
  amendment roll's `<document>` is `S.Amdt.` with an EMPTY `<document_number>`
  (e.g. roll 119-1-62), so it names no bill; since FIX-1408 the bill then comes
  from `<amendment><amendment_to_document_number>` (`S.Con.Res. 7` → type
  `S.Con.Res.` + number `7`, the same key and mint args as the `<document>`
  route). Any roll whose `<amendment_number>` is set carries it as
  `votes.metadata.amendment_number` (`S.Amdt. 454`); the purpose and title stay
  at `source_url`. An amendment or motion roll never advances the bill's status:
  a novel parent mints `floor_vote`. A target the parser cannot read (empty, a
  treaty document, a `PN`) logs `unrecognized amendment target '…'` and the
  roll stays unstored.
- **The seen-unstored record:** `pipeline_state` key
  `congress_votes:senate_rolls:<congress>`. It holds, per session, every roll
  that was fetched, parsed, and skipped before its insert, with `reason` and
  `seen_at`, plus `tail_closed`.
  - `no_proposal_reference`, `no_voted_at` and `unknown_cast` stay skipped while
    the record's `v` equals `SENATE_UNSTORED_VERSION` (`senate-unstored.ts`; 3
    since FIX-1430, when `Present, Giving Live Pair` began storing as `present`).
    `no_proposal_reference` means no `<document>` key AND no readable
    amendment target. A member's `<vote_cast>` is read by its text
    (`xmlText()`, `votes.ts`): a live pair's carries attributes
    (`pair="S375"`), which `String()` read as `[object Object]` and held the
    roll as `unknown_cast` until cc-300; the pair lands as
    `metadata.live_pair_with` on that member's row.
  - Every other reason (guard-absent, `bill_unresolved`, `no_matchable_records`)
    is fetched again 7 days after `seen_at`.
  - `tail_closed` marks a session that is over (17:00Z on 3 January after its
    year) and whose end was found cleanly; its tail is never walked again.
  - Insert failures, blocked rolls, transient errors and past-end answers are
    never recorded.
- **Clearing it.** Bump `SENATE_UNSTORED_VERSION` when the parser learns to store
  a roll it skips today (a new document type, the nomination stage). A record
  of another version is dropped whole, `tail_closed` flags included, with one
  line: `… is v1, not v2 — starting over (every roll fetched once)`. FIX-1408's
  bump (1 → 2, amendment targets) is the first.
  Deleting the row is also harmless: the next nightly fetches every unstored
  roll once, as before FIX-1407. The row is world-readable (`pipeline_state`'s
  public SELECT policy), so it holds roll ids, reasons, dates and flags only.

Reading a night: each Senate session logs one line, e.g.
`Senate session 2: tail after roll 258: 2 new, past end at roll 263 (3 consecutive misses) — fetched 5 in 5 GETs: …, 0 blocked (0 retries), 0 transient; 196 already stored, 60 seen-unstored skipped`.
The record logs `Senate unstored record: N known (…), +A added, −R retried`.
A blocked night adds `first HTTP 403 at GET n on roll r`.

```bash
node scripts/db-query.mjs --prod "SELECT value, updated_at FROM pipeline_state WHERE key = 'congress_votes:senate_rolls:119'"
```

### The turn of a Congress (FIX-1552)

The votes step turns itself. A Congress begins at 17:00Z on 3 January of an odd
year, noon Eastern: the 120th on Sunday 2027-01-03, so that day's 21:00Z nightly
is the first to read it. The rule is `congress-clock.ts`. A run reads the clock
once, when it starts, and never the nightly's nominal day.

- **Both for 60 days.** Until 2027-03-04 17:00Z a night runs the bills lists,
  the House walk and the Senate walk for the 120th, then for the 119th. A bill
  the 119th passed in December is signed in January, and `Became Public Law`
  reaches it only through its own Congress's list.
- **Sessions.** A session is asked for once it has begun: the first with its
  Congress, the second on 1 January of the even year. In 2027 nothing asks for
  2028. The 119th's second Senate session closes on the first clean walk after
  17:00Z on 3 January, not on the 1st.
- **A refused file.** A roll is stored only when the file is the one asked for
  (`checkRollFile`, `vote-roll-row.ts`): its own Congress, session and number,
  and for the House a vote dated in the session's year or on 1 to 3 January
  after it. Another roll's file counts as a miss, so three end a session as
  three "no such roll" answers do. It is named on the sync row
  (`refused_files`) and is not in `rows_failed`. A file that lacks one of those
  fields is read as before and counted (`unchecked_files`).
- **Why the check.** senate.gov answers a request for the 120th's vote *list*
  with the 119th's and a 200. For a 120th *roll* it redirects to
  `roll-call-vote-not-available.htm` (read once, 2026-12-26 00:15Z), a miss with
  or without the check. The re-read and vote-rolls walkers do not make it: they
  ask by ids already stored.
- **What a second Congress costs.** With nothing new, ten requests: four bills
  lists, three House and three Senate rolls, under a minute. If senate.gov
  answers all three with 403, their retries wait 7.5 minutes.
- **`CONGRESS_OVERRIDE`** reads the one Congress it names, alone.

What a night read is on its row, `metadata.congresses`: per Congress, in order,
the bills listed and each chamber's newest roll stored and asked for. The
receipts print a line for each (§1). A night that asks for nothing of a new
Congress is visible there and nowhere else.

```bash
node scripts/db-query.mjs --prod "SELECT started_at, status, metadata->'congresses' AS congresses, metadata->'refused_files' AS refused FROM data_sync_log WHERE pipeline = 'congress_votes' ORDER BY started_at DESC LIMIT 3"
```

The members' list, the merges (§New members' merges, below) and the district
lines do not turn by this rule; `docs/audits/2026-12-25-congress-turn.md` reads
each.

### New members' merges (FIX-1556)

The night Congress.gov lists a new member, the officials step inserts a row for
them. Most already have one: the candidate row the FEC stage made, which holds
their donations. The same step then merges the two (`congress/promote-candidates.ts`).
The candidate's row becomes the member. The row inserted that night is deleted
and its id redirects. At most 25 a night, in name order.

**A merge runs by itself only when the outside dataset confirms it:**
`legislators-current.json` lists the candidate row's own FEC id as the member's
current one. It does not matter whether the name or the id found the pair.

**A pair found by name, state and office alone is held.** It is not merged, it
takes no place under the 25, and it is asked again every night. The reason says
whether it will clear without anyone:

| the reason | clears by itself? |
|---|---|
| the dataset does not list the member | yes, the night it does |
| the dataset lists no FEC id for the member | usually. An appointed senator may never get one: Darline Graham, seated 2026-07-14, had none on 12-25 |
| the dataset does not say which id is current | rarely: the member filed twice for the same office. Write a line |
| the dataset's current id is another one | no, and **it is named for one night only.** The legislator-ids step at the end of that nightly gives the member the listed id, and a row that holds an id is never merged (FIX-1196), `merge` line or not |
| the dataset was not read | yes, the next night it is |

**While a pair is held** the member has two rows. Their own page, the district
page and My representatives show the member, with the votes and "No donor data
available". The donations are on the candidate's page. Search lists both, one as
Representative or Senator and one as Candidate for that office.

**Where to see them.** The receipts, section 1: one line of counts, then each
held and refused pair with its bioguide and FEC id. The whole record is on the
sync row:

```bash
node scripts/db-query.mjs --prod "SELECT started_at, jsonb_pretty(metadata->'promotions') FROM data_sync_log WHERE pipeline = 'congress_officials' ORDER BY started_at DESC LIMIT 1"
```

**Deciding a pair: `packages/data/src/pipelines/congress/promotions-reviewed.tsv`.**
One tab-separated line a pair, copied from the receipts' two ids: `verdict`,
`bioguide`, `fec_candidate_id`, `evidence_url`, `reviewed_on`, `note`. For
example (made-up ids, `→` for a tab):

```
merge→X000001→H6OH00001→https://www.fec.gov/data/candidate/H6OH00001/→2027-01-06→Craig 2027-01-06: same person
```

- **`merge`** runs the held pair at the next nightly. It needs an evidence URL.
  Open the FEC page and check that the candidate is this member: a father and
  son can share a name, a state and an office.
- **`never`** refuses the pair even when the dataset confirms it.
- **`hold`** decides nothing. It records that someone looked; the dataset can
  still confirm the pair.
- A line decides only the pair of exactly its two ids. It cannot settle a
  conflict between the name and the dataset, or two candidate rows of one name.
- The line is a commit on `main`; the nightly runs `main`'s code. It can stay
  after the merge.
- **A malformed line stops every `merge` line** until it is fixed, and the
  receipts name it. The merges the dataset confirms still run. A `never` line
  still counts while its two ids can be read.
- **There is no undo.** A `never` line written after a merge does nothing.

**Refused** means the name and the dataset disagree, one candidate row is claimed
for two members, or a `never` line. A refused pair stays refused until one of
those changes. **Not listed anywhere:** a new member that neither key pairs with
one candidate row, because there is none, or because two rows share the name and
the dataset has no current id.

The nightly reads the dataset only while `CIVITICS_PROMOTION_DATASET_KEY` is
"1" in `nightly.yml`. Without it nothing is confirmed, so every merge stops but a
`merge` line's.

The hand runner follows the same rule. It is a dry run unless given `--apply`,
prints held and refused pairs under their own headings, and without
`--dataset-key` nothing is confirmed:
`pnpm --filter @civitics/data data:promote:candidates -- --dataset-key`, or
`data:promote:candidates:prod` from the primary checkout.

### Former members' rows (FIX-1464)

`members.ts` reads only sitting members, so a member who left after the
platform started has no bioguide-keyed row. The House votes writer, the
bill-details resolver and `officials.ts`' preload all key on the bioguide, so
that member's casts, sponsorships and cosponsorships are dropped. Most such
members already have a row: their own FEC candidate stub, which claims an
`id.fec` that `unitedstates/congress-legislators` lists for them (cc-342). So
the script promotes the stub. It inserts a row only where nothing claims the
member. The plan is `packages/data/src/pipelines/congress/former-members.ts`
(pure). The I/O is `packages/data/src/scripts/promote-former-members.ts`
(`data:former-members`, `data:former-members:prod`). The sync row's pipeline
is `officials_former_members`.

**The set.** A `legislators-historical.json` listing qualifies when a term
ends after 2021-01-03 (the 117th Congress on) and no `officials` row carries
its bioguide. A listing the current file also has belongs to `officials.ts`,
not this script.

**The seven classes** (cc-415; manifest format 4 since cc-426), first match wins. Claims are read through `authoritativeClaims`:

| class | when | written |
|---|---|---|
| `hold_cross_bioguide` | an id is listed for another bioguide too, or a claimant carries a bioguide, and the shape is not the release's (below) | never |
| `hold_multi` | two or more rows claim the member's ids and R2′'s shape (below) does not hold; the reason names the failing condition, and the manifest names each claimant with its tier, live id, election year, cycle, which holds the last chamber's id, and which carries a `plum_id` | never |
| `hold_not_stub` | the one claimant is not `candidate`; or it carries a `plum_id` no `same_person` line passes, a retired claim or `is_synthetic`; or its live id is not listed for the member; or its role may not hold that id and H4's role line (below) does not fit | never |
| `hold_office` | the stub's live id is for the other chamber than the last term; it needs FIX-1187's prior-office write | never |
| `adopt_after_release` | FIX-1480's shape: the only cross claim is one listed id sitting as a prior id on another member's row, and the other claimants class as `adopt` | the release, then the stub |
| `adopt` | exactly one plain stub claims and its office agrees; or R2′'s shape holds | the stub (never a sibling) |
| `insert` | nothing claims any of the member's ids, or the dataset lists none | a new row |

**Two or more stubs (R2′, Craig's ruling H1 of 2026-12-12, replacing R2).**
The member is `adopt` when exactly one claimant holds the last chamber's id
live, that claimant passes the lone-stub test (the reviewed list included)
and its office agrees, and every other claimant is a `candidate` row whose
live id the feed lists for this member. Those others are **siblings**: the
manifest's `siblings` cell names each (`id|live|updated_at`), the apply never
writes one, and `--verify` reads each sibling's `updated_at` unchanged. A
sibling stays a campaign record. The person linker's K1 joins it to the member
at its next run (a `candidate` row whose every claim is listed for this one
bioguide is linked `feed_fec_id`, `person-links.ts`). No merge. A sibling's
`plum_id` does not stop the adopt. Any other shape stays `hold_multi`.

**A stub that carries a `plum_id`: the reviewed list (H2).** plum-book links
an appointee by name to the one non-sitting row of that name, a candidate stub
included (`plum-book/resolve.ts`). So the stub to adopt passes only on a
`same_person` line of
`packages/data/src/pipelines/congress/former-members-reviewed.tsv`
(`# format: former-members-reviewed/1`). A line is tab-separated: `verdict`
(`same_person`, `not_same`, `hold`), `bioguide`, `fec_candidate_id` (the
stub's live id), `plum_id`, `evidence_url`, `reviewed_on`, `note`. A line
decides a pair only when all three keys match the stub exactly. No line reads
`carries a plum_id, not reviewed`; `not_same` reads `…, reviewed: another
person`; `hold` reads `…, reviewed: hold`. A malformed line refuses the run.
**Craig writes every line**, after reading the dry run's PLUM facts; the line
is a commit. The dry run prints, for every claimant that carries a `plum_id`,
PLUM's own name and each position's title and agency from OpenSanctions'
`us_plum_book` file (the one plum-book reads), with the dataset's version.
A `plum_id` the file no longer holds prints `not in the dataset`. Under it is
the line to complete, with `<verdict>`, `<YYYY-MM-DD>` and `<note>` left as
placeholders so that it cannot parse unread. `--no-plum-facts` skips the
download. **A `plum_id` the file no longer holds still needs a line (Craig's
ruling 2 of 2026-12-15): its evidence is the appointee's own official page,
so the line to complete carries `<the appointee's own official page>` where
the evidence URL goes, and it cannot parse until the page is found and
named.** A `same_person` line passes only the `plum_id` test. The rest of the
lone-stub test still applies; a stub held on its role alone is H4's (below).
`--reviewed <tsv>` lets the dry run read a scratch list. Its manifest is
never appliable: `--apply` reads the committed list and refuses a manifest
whose `# reviewed:` sha256 differs.

**A stub held on its role alone: the role line (H4, Craig's ruling 1 of
2026-12-15, cc-426).** The lone-stub test checks, in order: the tier, the
`plum_id` verdict, a retired claim, `is_synthetic`, the live id listed for the
member, and last the role (`roleMayHoldFecOffice`). A stub that fails on the
role ALONE is not held for it when its role is one chamber's candidate role
(`Candidate for Senator` or `Candidate for Representative`, as
`ROLE_TO_OFFICE` maps them) and its live id is the other chamber's H or S id.
Its class is decided as if the role agreed, so `hold_office`, R2′ and the
release still apply, and an adopt carries `role_fix`: the role as read and
the candidate role of the live id's office (`Candidate for
Senator|Candidate for Representative` for Billy Long's stub on `H0MO07113`).
Any other role (`Candidate for President`, a sitting role, one the map
lacks), a P id, or an earlier failing check stays `hold_not_stub` with its
reason.

- **The apply.** In the member's one transaction, before the adopt, one
  UPDATE sets the corrected role. It is guarded on the row id,
  `tier = 'candidate'`, no `congress_gov`, the manifest's live id and
  `expected_plum`, and the role the dry run read.
- **A miss.** Zero rows rolls the transaction back, and the member is refused
  by name, never retried. A role that alone moved is `role_moved`; a resumed
  run is `already_applied`.
- **The record.** The adopt then runs as it is, so the corrected role is on
  the row only between the two statements. The provenance gains
  `role_fix: {from, to}`. Its `stub_role_title` is read by the adopt's own
  UPDATE, so it names the corrected role.
- **The dry run** prints each role line: the row's role, its live id, and
  each id the feed lists for the member with the rows that claim it.
- **Nothing else moves.** No other `candidate` row is swept. Roger Marshall's
  stub (`Candidate for Senator` on `H6KS01179`) and David Young's
  (`Candidate for Representative` on `S4IA00103`) are the clone's other two
  rows whose role and live id disagree; neither is in the set.

**The release (H3, FIX-1480's shape).** The member's only cross claim is one
listed id X sitting in `prior_fec_candidate_ids` (never the live id) of one
row R that carries another bioguide. The feed lists X for this member alone,
and R claims no other id of the member. The other claimants class as `adopt`
under the lone-stub rule or R2′. The manifest names the release:
`release` (`<R>:<X>`), `release_bioguide`, `release_live` and `release_to`.
`release_to` is `adopted` when X becomes a prior id of the adopted row, which
is a legal claim (FIX-1187's prior-office slot, never role-gated), so X keeps
exactly one claimant. It is `kept:<row>` when a remaining claimant already
holds X. In ONE transaction the apply does four things, or rolls back and is
refused by name:

1. It takes X off R's prior ids. The guard: R still carries the manifest's
   bioguide and live id, the live id is another, and X is among its prior
   ids. Nothing else on R moves.
2. It adopts the stub.
3. It appends X to the adopted row's prior ids, when `release_to` is
   `adopted`.
4. It reads X's claimants, which must be exactly the one named row.

The dry run prints what hangs on R under X. The store keys no row by a CAND_ID
except `external_source_refs`, which it counts. A money row keeps no CAND_ID,
so R's money is printed in all and the part that came in under X is said to be
untold (FIX-1474's question). Every other cross claim stays
`hold_cross_bioguide`, and a releasable one that still holds says why.

**What an adopt writes.** There is one adopt, and every adopted stub becomes
the member's `former` row (ruling R3′, cc-349). It writes
`source_ids || {congress_gov}` as a merge, `website_url`, and the last term's
`term_start` / `term_end`. It also
writes `tier = 'former'`, `is_active = false`, `role_title` Senator /
Representative, the chamber's body, the state's jurisdiction,
`district_name` in `officials.ts`' form, the party, and the dataset's name.
`metadata` keeps every key and gains `former_member_promotion` (the date, the
feed's `Last-Modified`, the manifest, the mode and the stub's old
`role_title`, and after a role line its `role_fix`, H4). Then come the `external_source_refs` row `officials.ts` writes
for a member and the primary-source refresh. The FEC id slots are never
touched, with one exception: an `adopt_after_release` with `release_to`
`adopted` appends the released id to the adopted row's
`prior_fec_candidate_ids`, and its provenance records the release
(`mode: adopt_after_release`, `released: {from, fec_id, to}`).

cc-344 kept a current-cycle candidate's stub `candidate` / active (R3, its
F5). That could not be applied: no stored field says a stub is a 2026
candidate. The cn stage writes `metadata.cycle` and `fec_election_yr` at mint
only. A 2024 file gives a sitting senator the seat's next election year
(Rubio, Vance, Sasse), and the members who did run in 2026 read 2024. A winner
is taken by bioguide when seated, because `officials.ts`' preload reads every
tier. A `former` row keeps its CAND_ID in fec-bulk's match index (FIX-1472).
The stub's year and cycle ride in the manifest as facts, and they decide
nothing. A `former` row is on neither side of a promotion pair, so the dry run
reads no promotion input.

**What an insert writes.** The same facts on a new `former`, inactive,
unverified row.

**The guards.** The adopt UPDATE asserts `tier = 'candidate'`, no
`congress_gov`, the manifest's live id, the manifest's `expected_plum` (the
`plum_id` the dry run read, or none: a stub plum-book linked after the dry run
is refused `plum_id_moved`, never adopted unreviewed), and that no other row
has the bioguide. The INSERT asserts that no row has the bioguide and none
claims the member's ids. The release's guards and the role line's are above. Zero rows written is
a refusal, counted and named on the sync row, never retried. A target that
already carries this bioguide counts as `already_applied`. Each member is one
transaction.

**Running it.**

```bash
pnpm --filter @civitics/data data:former-members -- --out <tsv> --cross-check   # dry run: GETs (feeds, PLUM when a plum_id claimant exists), reads, a manifest, no write, no claim
pnpm --filter @civitics/data data:former-members -- --out <tsv> --reviewed <scratch.tsv>   # what a set of verdicts would do; never appliable
pnpm --filter @civitics/data data:former-members -- --apply --manifest <tsv>     # adopt_after_release + adopt + insert rows only, under the FIX-950 claim
pnpm --filter @civitics/data data:former-members -- --verify --manifest <tsv>    # read-backs
```

The `:prod` script adds `--allow-prod`, which any non-local database
requires. `--only <bioguide,…>` and `--limit <n>` bound either mode. A refused
`--apply` (a missing file, another `# format:`, another `# db:`, a `# reviewed:`
that is not the committed list) exits 1 before the FIX-950 claim, so it
neither claims nor releases the session (cc-350, cc-415).

**The held members' supervised apply, in order** (cc-415 and cc-426 built it;
cc-428 ran it on prod, supervised, on format 4, on 12-17: "Applied
2026-12-17 (cc-428)" below):

1. Prod's dry run of 12-16 (cc-426), format 4, run with the primary's
   `.env.local.prod` as for cc-345:
   `docs/audits/2026-12-16-former-members-dry-run.tsv`. A set of 13: `adopt`
   4 (Inhofe, Mullin, Romney, Sinema), `adopt_after_release` 1 (Menendez),
   `hold_not_stub` 8, every one of the eight a `plum_id` stub "not
   reviewed". It prints the eight PLUM pairs with the line to complete under
   each, and Menendez's release with what hangs on the son's row. A second
   run on a scratch list of eight `same_person` lines read all 13 in a
   writing class, Long with his role line (the members audit, cc-426).
2. Craig gives his eight verdicts, each with its evidence page, before the
   apply's prompt is written.
3. The apply's prompt writes them into `former-members-reviewed.tsv`. That is
   a commit, landed on `main`.
4. The manifest is built on prod again, from the committed list, and
   reviewed and committed as `docs/audits/…-former-members-manifest.tsv`.
5. Craig's go.
6. `--apply`.
7. `--verify`, which reads the siblings' `updated_at`, Menendez's release
   and Long's role line.
8. The House re-read pass (§The votes re-read walker), on Craig's go.
   The Senate casts fill from the rolls' stamps at the vote-rolls walker's
   next run, and the bill-details re-reads at that walker's next run, with
   no new code.

**Prod (cc-345).** A worktree's `.env.local.prod` is a stub, so give tsx the
primary's file. Run from the cc-345 worktree's `packages\data`, in
PowerShell:

```powershell
pnpm exec tsx --env-file=C:\Users\Craig\Documents\Civitics\App\.env.local.prod src/scripts/promote-former-members.ts --allow-prod --cross-check --out ..\..\docs\audits\2026-11-30-former-members-manifest.tsv
pnpm exec tsx --env-file=C:\Users\Craig\Documents\Civitics\App\.env.local.prod src/scripts/promote-former-members.ts --allow-prod --apply --manifest ..\..\docs\audits\2026-11-30-former-members-manifest.tsv
pnpm exec tsx --env-file=C:\Users\Craig\Documents\Civitics\App\.env.local.prod src/scripts/promote-former-members.ts --allow-prod --verify --manifest ..\..\docs\audits\2026-11-30-former-members-manifest.tsv
```

Review and commit the manifest between the first line and the second.

**Applied 2026-12-01 (cc-345).** The manifest
(`docs/audits/2026-11-30-former-members-manifest.tsv`) was built on prod at
02:25:10Z from the feeds of `Tue, 01 Dec 2026 02:01:45 GMT`. Its set is 192
members. The apply ran on Craig's go, after a gate wait that opened at
02:27:46Z. The process ran 02:27:54Z–02:28:32Z, and the sync row
`officials_former_members` spans 02:27:57.458Z–02:28:31.557Z (33,555 ms). It
**adopted 177, inserted 2 and refused 0**; `already_applied` was 0. No
dispatcher tick and no `skipped` sync row fell inside the span. `--verify`
read back 179 of 179 (bioguide map 721 entries, 0 collisions). A second dry
run's set is the 13 held members. Held, by class:

- `hold_cross_bioguide`: Menendez `M000639`. His 1992 House id `H2NJ13075`
  sits in `prior_fec_candidate_ids` of Rep. Rob Menendez's row
  (`M001226`; FIX-1480).
- `hold_multi`: Inhofe, Mullin, Romney, Sinema.
- `hold_not_stub` (the stub carries a `plum_id`): Bishop, Chavez-DeRemer,
  Haaland, Long, Loeffler, Maloney, Molinaro, Waltz.

The person links resolve them (FIX-1475).

**Applied 2026-12-17 (cc-428).** Craig's eight verdicts of 12-15, all
`same_person`, are the reviewed list's eight lines (`lines=8
sha256=9ac076e8…`). The manifest
(`docs/audits/2026-12-17-former-members-manifest.tsv`, format 4) was built on
prod at 00:49:40Z from the feeds of `Wed, 16 Dec 2026 23:41:42 GMT`, in
6.9 s. Its set is 13: `adopt` 12, `adopt_after_release` 1, every hold 0,
`insert` 0, role lines 1. The apply ran on Craig's go, after a gate wait that
opened at 00:56:51Z. The process ran 00:56:59Z–00:57:07Z, and the sync row
`officials_former_members` (`5d6ba878…`) spans 00:57:01.922Z–00:57:06.027Z
(3,736 ms). It **wrote 13 and refused 0** (adopt 12, adopt after release 1);
`already_applied` was 0. No dispatcher tick and no `skipped` sync row fell
inside the span.

- **Long's role line.** `b95c3431…` read `Candidate for Senator` on
  `H0MO07113`. The role line set `Candidate for Representative`, and the
  adopt `Representative`. The provenance's `role_fix` is that pair.
- **Menendez's release (FIX-1480).** `H2NJ13075` came off Rep. Rob
  Menendez's row `747c96d0…` (`M001226`, live `H2NJ08232`, both unchanged).
  It is now a prior id of the adopted `92809489…` (`M000639`, live
  `S6NJ00289`), its one claimant.
- **R2′.** Inhofe, Mullin, Romney and Sinema were adopted on the stub that
  holds the last chamber's id. Their siblings (`658195bc…`, `6cf209a4…`,
  `c38782bf…`, `b22ae238…`) were not written, and `--verify` read each
  `updated_at` unchanged. The person linker joins them at its next run.
- **The read-backs.** `--verify` held 13 of 13 (4 siblings, 1 release, 1
  role line; bioguide map 735 entries, 0 collisions). A second dry run's set
  is **0**. `fix1464-read-day-after.sql` read 735 bioguide-keyed rows: 538
  elected and active, 197 former and inactive (722, 538 and 184 before), 0
  on two rows, 0 candidates carrying one.
- **The clone ran first.** Its set is 4. Bishop and Long were adopted, Long on
  his role line. Molinaro and Waltz stay held, because the clone's `plum_id`s
  are not prod's.

**The day after (cc-437).** Read on prod 04:48–04:50Z 2026-12-19 with
`fix1464-read-day-after.sql` (cc-437 added `the_13`, `the_13_index` and
`the_six_senate`, and moved its floors to the apply) and the five companion
files. FIX-1464's day-after record is **not** made: the six senators' read
misses.

| read | expected | read |
|---|---|---|
| `the_13` | 13 rows, cc-428's ids, `former`, inactive | 13 of 13. 7 were touched by the 12-17 nightly's departed-term pass (21:07:43–44Z, `written` 7); each is still `former` and inactive |
| two rows / candidates | 0, 0 | 0, 0 (735 bioguide rows: 538 elected, 197 former) |
| `promoted_not_former_inactive` | Sherrod Brown alone | Sherrod Brown alone (`elected`, `term_start` 2026-12-15) |
| `the_13_index` | 13, former, refreshed after the apply | 13, `former` (7 Former Representative, 6 Former Senator), refreshed 06:03:08Z 12-18 |
| `fix1478-read-search-index.sql` | both differences empty | both empty; 197 former, 0 with a chamber or activity |
| `the_six_senate` | each holds Senate rows; 0 held | **miss**: Inhofe 693, Menendez 1,194, Romney 1,200, Sinema 1,200, Mullin 513 rows, all created after the apply; 806 rolls still hold Mullin (806), Romney (98) and Sinema (98); Loeffler 0 rows and on no stamp |
| casts runs since 12-17 | one `complete` from stamps, none refused | 6 `complete`, 1,200 rolls and 4,794 rows from stamps, 0 refused, 0 disagreements, switch on |
| re-reads waiting | 0, 0 | 0, 0 |
| bill-details runs since 12-17 | the due re-reads done | 356 selected (03:05Z 12-17), 356 done by 12:32:58Z over five runs, 0 left; sponsors set 25, cosponsors inserted 446 |

- **The 806 held rolls** are the walker's queue, not a refusal. The
  from-stamps pass takes `STAMP_ROLL_LIMIT` (200) rolls a run in Congress,
  session and roll order. It has drained Inhofe and Menendez. 98 rolls of
  118-2 still hold all three; 708 of 119-1 and 119-2 hold Mullin alone.
- **Loeffler** has no stored Senate roll to hold her. The stored span starts
  at `senate-117-1-00003` (2021-01-20), the day her term ended, and no stamp
  names `L000594`.
- **Craig's look** at Bishop's, Long's and Haaland's pages: "all three as
  expected".

**The six senators (cc-452).** Read on prod at 01:18:48Z 2026-12-23 with
`fix1464-read-day-after.sql`. No Senate `vote_rolls` row holds any of the six
unresolved, so FIX-1464's day-after line is recorded.

| member | Senate `votes` rows, all created after the apply | span | rolls still holding | cc-437 |
|---|---|---|---|---|
| Inhofe | 693 | 2021-01-20 → 2022-12-22 | 0 | 693 |
| Loeffler | 0 | none | 0 | 0 |
| Menendez | 1,194 | 2021-01-20 → 2024-08-01 | 0 | 1,194 |
| Mullin | 1,319 | 2023-01-23 → 2026-03-23 | 0 | 513, 806 held |
| Romney | 1,298 | 2021-01-20 → 2024-12-21 | 0 | 1,200, 98 held |
| Sinema | 1,298 | 2021-01-20 → 2024-12-21 | 0 | 1,200, 98 held |

- The rows that came in equal the rolls that were held: 806, 98 and 98.
- Loeffler's 0 rows are her term's. The stored span begins 2021-01-20, the last
  day of her term.
- The rest of the read is as cc-437 left it: 735 bioguide rows (538 elected and
  active, 197 former and inactive), 0 on two rows, 0 candidates carrying one,
  and Sherrod Brown alone in `promoted_not_former_inactive`.

**The manifest's header.**

- `# format:` names the build's manifest format (`former-members/4` since
  cc-426; `former-members/3` was cc-415's and `former-members/2` cc-349's).
  `--apply` and `--verify` refuse any other format, and a manifest with no
  format line, before any statement. The refusal says to run the dry run
  again. cc-344's manifests have no format line, so none of them can be
  applied. Format 3 added the columns `expected_plum`, `siblings`,
  `release`, `release_bioguide`, `release_live`, `release_to` and
  `plum_facts`, and a `|plum` mark on a claimant. Format 4 adds `role_fix`
  (`<from>|<to>`, H4).
- `# reviewed:` names the reviewed list the plan read, its line count and its
  sha256 (LF-normalised). `--apply` refuses a manifest whose sha256 is not
  the committed list's.
- `# plum_dataset:` names the PLUM file's version, `last_change` and
  `updated_at`, or why it was not read.
- `# db:` names the database it was built on, as `user@host:port/db`. Both
  modes refuse a manifest from another database, so prod's manifest is built
  on prod. A clone manifest is a rehearsal only: the clone's ids predate the
  09-17 promotions.
- `# current_cycle_donations:` says whether that column was read. The column
  counts each adopt stub's donation rows of cycle 2026 or later, and is filled
  only under `--with-cycle-donations` (default off). It is the dry run's
  heaviest read: an index scan over every donation row the adopt stubs hold,
  about 387,000 on the clone. It decides nothing, so it is there for a
  reviewer who wants to see who has recent money. Without the flag, and with
  no release in the plan, the dry run issues no statement against
  `financial_relationships`. A release adds one small read: the releasing
  row's money by type.

**The read-backs** (`--verify`). The House bioguide map has no collision. Every
applied adopt (either class) and insert is `former` and inactive, and its
bioguide is on one row (an adopt's on its stub). Its `fec_candidate_id`
equals the manifest's `expected_live`, which is empty for an insert. Every
sibling reads the `updated_at` the dry run recorded. A release reads the
releasing row with its bioguide and live id unchanged and without the id, and
the id claimed by exactly the row `release_to` names. A role-line row reads
its provenance's `role_fix` as the manifest's pair, and the adopt's role.

**Resuming.** Re-run the same apply. Applied rows count as
`already_applied`, and the rest are written.

**Never by hand, and not by the script.** No vacuum, rebuild or refresh runs
here. Each derived layer has its owner:

- the House bioguide map and bill-details read the rows at their next run;
- `rebuild_entity_search_index` and `rebuild_all_primary_sources` run in
  `refresh-derived-mvs-daily`. Since FIX-1478 (cc-347) the search index keeps
  a former member of Congress (an inactive row with a bioguide) as status
  `former`, labelled `Former <role>`, with no chamber and no `activity_at`;
- the three page caches and `official_content_ids` are four units of the same
  daily (FIX-1520, §The page caches and the sitemap's officials set);
- `refresh_group_donor_rollup` is weekly.

To land a member's votes, run the re-read walker (§The votes re-read
walker). Since FIX-1472 (cc-346), fec-bulk's weekly match index reads every
row that holds a claim, active or not, so an adopted `former` stub keeps
taking its CAND_ID's money.

**A day after (cc-353, prod at 00:17:37–39Z 12-02).** These were read with
`scripts/fix1464-read-day-after.sql` and `scripts/fix1478-read-search-index.sql`.

- **The 179 rows hold.** Every row carrying `former_member_promotion` reads
  `former`, inactive and `primary_source = 'congress_gov'`. None was written
  after the apply: the newest `updated_at` is 02:28:31Z 12-01.
- **No collisions.** 0 bioguides sit on two rows, and 0 candidates carry one.
- **Bioguide-keyed rows: 722.** 540 are elected and active, 182 former and
  inactive (cc-345: 538 and 183).
- **The 12-01 nightly's members read** (`congress_officials`
  21:06:16–21:07:31Z, GHA `46744956809`) was complete: 1 inserted, 539
  updated, 0 failed.
  - **Mark Tedford** (`T000493`, OK-1) has one row, `29df5992-…`. It is
    named Mark Tedford, Representative, elected, active, District 1. The
    feed's `official_full` ("Kevin Hern") did not reach the row.
  - The row's `created_at` is 05-11 and its `primary_source` still reads
    `fec`. So the run's one insert was most likely carried onto his FEC stub
    (`H6OK01235`) by the promotion step.
  - **Kevin Hern** (`H001082`, `85b6c252-…`) is a Senator, elected and
    active, written 21:07:25Z 12-01. He was one of the four `former` rows
    before cc-345.
- **The search index (FIX-1478).** The 06:03Z 12-01 daily stamped it
  (196.7 s, complete, 13 of 13 units).
  - It holds 183 `former` official rows and 32,977 active.
  - The 182 inactive bioguide officials (0 merge stubs) are all among them.
    The 183rd is Hern, made active after the stamp.
  - 0 `former` rows carry a chamber or an `activity_at`.
  - All 179 promoted rows are `former` with a `Former` label. In all, 22
    rows read `Former Senator` and 161 `Former Representative`.
  - Sherrod Brown reads `Former Senator`, chamber NULL.
  - The chamber facet: house 470, senate 113.

### Term dates (FIX-1487)

A member of Congress's `officials.term_start` is the first day of their
unbroken service in the chamber the row holds ("in this chamber since"), and
`term_end` is the day it ended. Both come from the congress-legislators feeds,
in the officials phase (`congress/officials.ts`), by one rule
(`congress/term-dates.ts`, `chamberRun`). It takes the member's feed terms of
the row's chamber, the last one, and walks back while the term before ends no
more than 31 days before the next one starts. A sitting Representative gets
that run's end, and a sitting senator's end stays null (not ruled on). After
the reconcile step, `departed-term-dates.ts` gives every inactive Senator or
Representative row its run's start and end. It writes only a row whose dates
differ, so a second night writes 0. It holds back a feed end later than the
run's day (the end is null and the row is named). **No feed, no write:** the
two GETs share one 60 s bound and never throw. A failed load sends neither
column on an update and skips the departed step. A member the feed does not
list with a term of the row's chamber keeps its stored dates and is named. An
insert with no feed dates falls back to Jan 3 of Congress.gov's year, with a
null end. The `congress_officials` sync row carries one `metadata.term_dates`
block. It holds the mode (`feed`, or `stored` and the reason), `set_from_feed`,
`kept_as_stored` with up to 20 `kept_named`, and `departed` (rows read,
written, the classes, the ends held back). **The dry run** reads both feeds and
every bioguide row in one READ ONLY transaction (30 s, no claim), and writes
nothing: `pnpm --filter @civitics/data data:term-dates -- --out <tsv>`, or
`data:term-dates:prod` from the primary checkout. Its file lists every row it
read with `term_start_before` / `term_end_before` beside the values the
officials phase will write. Prod's, read before the first write, is
`docs/audits/2026-12-07-fix1487-term-dates-plan.tsv`. To put a row back, set
its two columns to its `*_before` cells by id (`UPDATE public.officials SET
term_start = …, term_end = … WHERE id = …`). A sitting row is rewritten by the
next nightly while the writer is in the tree; revert the writer first.
The pages print a term through `apps/civitics/src/lib/term-line.ts`: "present"
only for an active record with no end, and "end date not on record" for an
inactive one with none.

**What an official's header says of a former holder (cc-472).** The role line
reads "Former <title>" when the grey Former pill shows: the row is inactive
and, on a linked person's page, no record of theirs is an office held now
(`personHeader`, then `headerRoleLine` in `person-records.ts`). A candidacy
keeps its title, active or not, and a title already stored as "Former …" is
not doubled. The Term line reads "dates not on record" when the record the
header describes is ended, is not a candidacy and holds neither `term_start`
nor `term_end` (`headerTermLine` in `term-line.ts`): 4,165 of the clone's
4,605 inactive office rows on 2026-12-25, most of them `plum_book` and
Legistar rows. The JSON-LD `jobTitle`, the page's description and the OG image
print the stored title, and the directory's card and list are as they were.
Both lines are words over the row: a wrong title, a missing date or a wrong
`is_active` is the row's writer's to fix. The clone holds 757 inactive
officials with an open appointment the PLUM Book or the Senate's record calls
current; their pages read "Former" while the agency's Leadership list, which
reads the edge, says "Current" (FIX-1548).

**The tenure tag reads the same clock (cc-382).** The rule tagger's tenure tag
(`tagOfficials` in `packages/data/src/pipelines/tags/rules.ts`, every night:
`freshman` under 2 years, `sophomore` under 6, `veteran` under 12, else
`senior`) counts on the page's Years-in-office clock (FIX-1490, ruling 5a). The
function is `packages/data/src/pipelines/tags/tenure.ts` (`tenureTag`), a copy
of `term-line.ts`'s `termHasEnded` and `yearsInOffice`, because `packages/data`
does not import from the app. A record that has ended (inactive, or an end on
or before the run's day, UTC) counts to its end, any other to the run, and an
ended record with no end on record gets no tag. `metadata.years_in_office` is
the whole years of 365.25 days and `metadata.through` the day counted to.
`tenure.test.ts` carries `term-line.test.ts`'s table of cases, and the two
tables are kept equal by hand: change one clock, change both. The tagger
writes every official rule tag whose content moved, so the first nightly after a
landing is the receipt; `scripts/fix1490-read-tenure-tags.sql` reads it. Since
FIX-1517 that file's `written` and `newest_tenure_write` read the row's first
write, not the last nightly: an unchanged row keeps its `created_at`, and a
sitting member's tenure row is updated in place (its `through` moves).

**Receipts (cc-376, prod at 01:27–01:30Z 12-09; FIX-1487 recorded).** Read it:
`scripts/fix1487-read-first-nightly.sql`, which prints the sync row's
`term_dates` block, the thirteen named rows beside the plan's after-cells and
the classes of the bioguide rows; the nightly's log; and the dry run.

- **The first write was the 12-08 nightly** (GHA 48161181771, created
  21:05:22Z). Its `congress_officials` row `342fecd6` ran 21:06:04–21:06:37Z
  and is `complete`: 0 inserted, 539 updated.
  - `term_dates`: mode `feed` in 264 ms, both feeds Last-Modified Wed, 02 Dec
    2026 19:24:00 GMT. `set_from_feed` 539, `kept_as_stored` 0,
    `inserted_year_only` 0.
  - `departed`: mode `ran`, 183 read. `write` 157, `write_future` 1, `same`
    25, every other class 0. 158 written, `write_failed` 0. The end held back
    is Gomez's (feed end 2027-01-03).
  - The log: `FIX-1487: term dates from the feed — 539 set, 0 kept as stored`,
    then `FIX-1487: departed members' term dates — 183 inactive rows read, 158
    written (25 already the feed's; 0 not in the feed; 0 with no term of their
    chamber; 1 end(s) held back)` and `named: G000585 Jimmy Gomez feed end
    2027-01-03`. No `⚠` line.
- **The rows at 01:27:39Z 12-09:** 722 bioguide rows, of which 438 are active
  Representatives, 101 active Senators, 161 inactive Representatives and 22
  inactive Senators.
  - Each of the thirteen named rows reads the plan's after-cells. Darline
    Graham's is 2026-07-14 → null and Lindsey Graham's 2003-01-07 →
    2026-07-11. McCarthy's is 2007-01-04 → 2023-12-31 and Feinstein's
    1992-11-04 → 2023-09-28.
  - Every active Representative ends 2027-01-03, and no active Senator holds
    an end. No inactive row's end is after 12-09, and no active row lacks a
    start. The one inactive member row with a null end is Gomez's (held back).
- **The dry run after it** (01:30:15Z 12-09, the same feeds) plans nothing.
  - sitting: `write` 0, `same` 539. departed: `write` 0, `write_future` 0,
    `same` 183, with Gomez `same (end held back)`.
  - By `official_id`, its 722 `*_before` cells and `is_active` values equal
    the 12-07 plan's `*_after` cells and `is_active`: 0 differences.
- **The two members the feed and Congress.gov disagree on:**
  - Gomez: Congress.gov dropped him, and his row has been inactive since
    12-05. The feed still ends his term 2027-01-03. His row reads 2017-07-11
    → null. The night the feed records the resignation, the departed step
    writes his end.
  - Armstrong: the feed ended his Senate term 2026-11-30, when Hern took the
    seat. Congress.gov still lists him: the 12-08 reconcile read `0 departed
    members (539 active, feed 539)`, and the Senate pool read 101. His row is
    an active Senator, 2026-03-24 → null, and Hern's is 2026-11-30 → null.
    Each of the 12-08 Senate rolls stored 100 votes. When Congress.gov drops
    him, the reconcile makes him inactive, and the departed step dates him the
    same night.

**Receipts (cc-392, prod at 01:42:13Z 12-11; FIX-1490 recorded).** Read it:
`scripts/fix1490-read-tenure-tags.sql`, and the logs of the 12-09 and 12-10
nightlies.

- **The tagger.** Two nightlies have run the rule since cc-382 landed (04:37Z
  12-09). Both checkouts carry `146a5144`: GHA 48405075483 (created 21:05:22Z
  12-09, `3884e915`) and 48647350631 (created 21:05:22Z 12-10, `6bd4df5b`).
  The schedule run of 05:13:52Z 12-09 stood down (`already_ran`).
  - Each wrote 8,794 official rule tags. The 12-09 run cleared 8,795 prior
    tags and the 12-10 run 8,794.
  - The tags on the table are 12-10's. Every tenure tag's `created_at` is
    21:17:50.284Z, and `tag_rules` closed `complete` 21:10:02–21:17:58Z with
    122,077 rows.
- **The named rows:**
  - Suozzi is `sophomore` 2, counted to today (2024-02-13 →).
  - Kim and Schiff are each `sophomore` 2 (2024-12-09 →).
  - McCarthy is `senior` 16, counted to his end (2007-01-04 → 2023-12-31; 19
    to today).
  - Lindsey Graham is `senior` 23, to his end on 2026-07-11, and Darline Graham
    is `freshman` 0.
- **The bioguide rows:** 721 of 722 carry one tenure tag, and none carries two.
  - Active: `senior` 166, `veteran` 136, `sophomore` 146, `freshman` 91 (all
    539).
  - Inactive: 182 tagged (`senior` 73, `veteran` 48, `sophomore` 44,
    `freshman` 17). Each counts to its end: `inactive_not_start_to_end` is 0.
  - `inactive_member_null_end_tagged` is empty. The one untagged bioguide row
    is therefore the one inactive member with no end, Gomez's.
- **The log, both nights alike:**
  - `FIX-1487: term dates from the feed — 539 set, 0 kept as stored` (feeds
    Last-Modified Wed, 02 Dec 2026 19:24:00 GMT).
  - `FIX-1487: departed members' term dates — 183 inactive rows read, 0
    written (183 already the feed's; 0 not in the feed; 0 with no term of
    their chamber; 1 end(s) held back)`, then `named: G000585 Jimmy Gomez feed
    end 2027-01-03`.
  - `reconcile-former-members: 0 departed members (539 active, feed 539)`, and
    `Senate pool: … → 101 current members`.
  - `FIX-948: Senate key lis — 329 LIS ids, 722 bioguide rows · sitting
    100/100`.
  - The Senate tail: 12-09 `tail after roll 296: 3 new, past end at roll 302`,
    and 12-10 `tail after roll 299: 2 new, past end at roll 304`.
- **Gomez:** the feed still ends his term 2027-01-03, so his end stays held
  back and his row reads 2017-07-11 → null. With no end on record, he has no
  tenure tag.
- **Armstrong:** Congress.gov still lists him (0 departed, Senate pool 101,
  both nights), and no line names him. He is an active Senator in the search
  index.

### Person links (FIX-1475)

A row in `officials` is a role, and one person can hold several: a senator
row and two FEC candidate stubs, a former member's row and the vice
president's seed row. Craig's rulings of 2026-11-28 (P1–P6) link those rows
to one person and move nothing. Every fact stays on the row that produced it.
The person's page will be the primary row's existing `/officials/[id]`, and
the primary is the row that carries the bioguide. The plan is
`packages/data/src/pipelines/congress/person-links.ts` (pure). The I/O is
`packages/data/src/scripts/link-official-persons.ts` (`data:person-links`,
`data:person-links:prod`). The sync row's pipeline is `official_person_links`.

**The tables are a migration.** The file is
`supabase/migrations/20261202001000_fix1475_people_official_person_links.sql`.
cc-350 held it at `supabase/held/`, and cc-354 moved it into the migrations
with one `git mv` and pushed it on its own. The linker writes the tables.
The app reads them from cc-370 on: the person page and its 307, below.

**Prod (cc-354).**

- **The push:** class P, alone, under the gate's claim
  05:33:22.000–05:33:23.215Z 12-02. The read-back NOTICE found both tables
  empty, three foreign keys `ON DELETE CASCADE` and RLS on. Head
  `20261202001000`, 585 migrations; `anon` reads both tables.
- **The apply:** the manifest `docs/audits/2026-12-01-person-links-manifest.tsv`,
  built on prod at 05:33:59Z. The command ran 05:41:13.7–05:41:23.8Z under
  the script's own claim, with the sync row at 05:41:16.3–05:41:23.3Z.
  - It made 27 people and 54 links: `primary_bioguide` 27, `feed_fec_id` 26
    and `executive_bioguide` 1, the vice president's seed on Vance's former
    Senate row.
  - Every person has two links, and 0 were refused.
  - `--verify` held, and a second dry run planned nothing.
- **The holds:** 33 `hold_no_primary` rows over 17 keys, the clone's keys;
  every other class 0. `# single_row` is 308.
- **Why prod is smaller than the clone** (182 people, 379 links on the same
  feeds): 158 of the clone's sibling stubs are, on prod, merge shells. Each
  is a live candidate row whose own FEC id is retired into
  `merged_fec_candidate_ids`, and the member's row carries that id.
  `authoritativeClaims()` drops a retired id, so K1 never reaches the stub.
  Thirteen more stubs had become the member's own row by promotion, and one
  was deleted. The clone predates the merges. Whether K1 should read a
  retired id was not decided then. Craig's ruling R2 (12-02) says it may
  when the member's own row claims the id. That is K1r below (cc-361).
- **The reviewed list's input:** `docs/audits/2026-12-01-person-links-candidates.tsv`,
  97 pairs by name: 51 executive rows and 46 presidential stubs.

**Prod (cc-361, K1r, Craig's go).**

- **The manifest:** `docs/audits/2026-12-03-person-links-manifest-2.tsv`,
  format 2, built on prod at 01:21:20Z 12-04 (2.8 s, 1,355 rows read, 15
  redirects). The read is one `Seq Scan on officials`.
- **The apply** ran 02:22:10.4–02:23:14.1Z under the script's own claim. The
  sync row `c804543c` ran 02:22:13.0–02:23:13.6Z and is complete: 507
  inserted, 0 failed, 59,905 ms. The first attempt at 02:21:04Z was refused
  before the claim, because an `entity_connections_rebuild` crawl chunk was
  live (02:21:00–02:21:13Z). It wrote nothing.
  - It created 242 people and extended 13 of the 27, with 0 removed and 0
    refused.
  - It wrote 507 links: `primary_bioguide` 242 and `feed_fec_id` 265. All
    265 are retired links (218 House stubs, 47 Senate stubs). That is cc-354's
    158 shells plus the clone's 108, less Ruiz's.
  - Prod now holds 269 people and 561 links: `primary_bioguide` 269,
    `feed_fec_id` 291, `executive_bioguide` 1. That is 246 people of two
    links and 23 of three.
  - `--verify` held, with 507 of 507 rows read back. A second dry run
    planned nothing, and its hold rows were byte-identical.
- **The holds:** the same 33 `hold_no_primary` rows over 17 keys, plus one
  `hold_retired_unheld`. That is Ruiz's House stub `37f0714a`: its
  `merged_into` names `2b30b530`, a row that no longer exists and that no
  redirect names (FIX-1485). `# mixed_claims` is 0.
- **The reviewed list's input:** `docs/audits/2026-12-03-person-links-candidates-2.tsv`,
  95 pairs: 49 executive rows and 46 presidential stubs. The two pairs that
  left (Barrett `53a27958` and Johnson `91baa852`) have rows that are now
  linked by K1r. Barrett's row links to `B001321`, not to the `B000177` the
  name had matched.

- `people` has one row a person: `primary_official_id` (unique) and the
  `display_name` it had at link time.
- `official_person_links` has one row an `officials` row that belongs to a
  person. `official_id` is the primary key, so a row belongs to at most one
  person, and the primary has a link too (at most one a person).
- `evidence_kind` is what linked the row, and `evidence_ref` names that key:
  the bioguide, the feed file and ids, or the executive.json term. Never a
  uuid alone.
- Both foreign keys to `officials` are `ON DELETE CASCADE`, and a link
  cascades from its person. A delete of an `officials` row behaves as it did
  before the tables. A deleted sibling takes its own link. A deleted primary
  takes its person and every link. A promotion deletes the elected row, which
  is the primary, so the person dissolves, and the linker's next run
  re-derives it around the surviving row. The tables are deliberately not in
  `promote_candidate_to_elected()`'s rewrite list.
- RLS is on, with one SELECT policy to anon and authenticated. Writes go to
  service_role (SELECT, INSERT, UPDATE, DELETE). The linker connects as
  postgres.

**What may link two rows** (`evidence_kind`):

| kind | key |
|---|---|
| `primary_bioguide` | the person's primary, the one row that carries the bioguide |
| `feed_fec_id` | K1: a `candidate` stub every one of whose `authoritativeClaims` the congress-legislators feeds list for that bioguide and no other. K1r, the retired key (R2, cc-361): a merge shell, a `candidate` row with **no** authoritative claim whose retired ids (`merged_fec_candidate_ids`, or the older scalar) the feeds list for that bioguide alone, and which the primary's row claims, every one. Its `evidence_ref` ends ` retired` |
| `executive_bioguide` | K2: an executive seed row. Its seed id names the office (`potus_current` → `prez`, `vpotus_current` → `viceprez`), and executive.json's term of that office starting on the seed row's `term_start` names the holder's bioguide |
| `reviewed` | K3: a `link` line of the reviewed list (`person-links-reviewed.tsv`, cc-377), by its two source keys |
| `feed_wikidata_id` | K4 (cc-377): a row whose OWN source key, `source_ids.wikidata_id` on a `wikidata_agency_leadership` row, is the feeds' `id.wikidata` for that bioguide. In the CHECK since cc-378 (`20261208000000`) |
| `primary_reviewed` | the person's page row when no row of the person carries a bioguide: the president's seed row, named by a reviewed `seed:` line (D4, X1a, cc-377). In the CHECK since cc-378 (`20261208000000`) |

**What may never link two rows:** a name. `full_name` rides in the manifest
for the reader and decides nothing. Sanders' two presidential stubs claim
`P60007168` and `P40019242`, which the feeds do not list for him, so K1 does
not link them. Craig reviewed them (12-07): `P60007168` is a `link` line of
the reviewed list and `P40019242` a `hold` line (K3, below).

**The classes**, first match wins, for each row the keys reach:

| class | when | written |
|---|---|---|
| `primary` | the primary's own link, for a new person or one missing it | the person + the link |
| `link` | a sibling every test passes | the link |
| `dissolve` | an existing person under two links that gains none | the person removed |
| `hold_no_primary` | no row carries the listing's bioguide, or two do, and two or more rows would be the person (a shell among them); or K2's holder has no bioguide, or no single term matches | never |
| `hold_cross_bioguide` | the sibling carries a bioguide, or claims (a shell: retired) an id listed for another bioguide too | never |
| `hold_unlisted_id` | the sibling claims (a shell: retired) an id the feeds list for no bioguide | never |
| `hold_not_candidate` | the sibling's tier is not `candidate` | never |
| `hold_retired_unheld` | a shell only: the primary does not authoritatively claim every one of its retired ids, or its `merged_into`, when it has one, is not the primary, directly or through `official_redirects` (single-hop) | never |
| `hold_reviewed_unresolved` | K3: a `link` line's row key is on no row or on two, or resolves to the primary itself | never |
| `hold_reviewed_never` | a key (K1, K1r, K2, K4) would link a pair a `never` line names | never |
| `hold_other_person` | the sibling, or the primary, is linked to another person already | never |

A listing whose ids only one row claims or retired, with no bioguide row, has
nobody to link. It is counted (`# single_row:`) and not listed.

**A row with a live or prior claim and a retired id** stays K1's, by its
claim, exactly as before R2. Its retired ids are not read. The manifest counts
those rows (`# mixed_claims:`). Nothing un-retires an id: the merge tool and
FIX-956's conversion only add to the retired list, and `persistNewFecIds`
refuses to write a retired id back. It can still give a shell a *different*
live id, and that row is then K1's.

**Running it.**

```bash
pnpm --filter @civitics/data data:person-links -- --out <tsv>                  # dry run: three GETs, reads, a manifest, no write, no claim
pnpm --filter @civitics/data data:person-links -- --apply --manifest <tsv>     # one transaction a person, under the FIX-950 claim
pnpm --filter @civitics/data data:person-links -- --verify --manifest <tsv>    # the invariants and the read-backs
pnpm --filter @civitics/data data:person-links -- --candidates <tsv>           # the reviewed list's input: pairs by NAME, never a link
```

The `:prod` script adds `--allow-prod`. `--only <bioguide,…>` bounds the apply
and the verify. The dry run reads absent tables as empty and says so in
`# tables:`. The apply and the verify refuse without them.

**Prod.** The tables are on prod (cc-354). Run from the worktree's
`packages\data` in PowerShell, with the primary's env file:

```powershell
pnpm exec tsx --env-file=C:\Users\Craig\Documents\Civitics\App\.env.local.prod src/scripts/link-official-persons.ts --allow-prod --out ..\..\docs\audits\<date>-person-links-manifest.tsv
pnpm exec tsx --env-file=C:\Users\Craig\Documents\Civitics\App\.env.local.prod src/scripts/link-official-persons.ts --allow-prod --apply --manifest ..\..\docs\audits\<date>-person-links-manifest.tsv
pnpm exec tsx --env-file=C:\Users\Craig\Documents\Civitics\App\.env.local.prod src/scripts/link-official-persons.ts --allow-prod --verify --manifest ..\..\docs\audits\<date>-person-links-manifest.tsv
```

**The manifest.** `# format: person-links/3` (cc-377) and `# db:` carry the
same rules as the former-members manifest. Format 2 (cc-361) added the
`retired` column (the row's retired ids, sorted), `hold_retired_unheld` in
`# counts:`, and the `# retired_links:` and `# mixed_claims:` lines. Format 3
adds the `row_key` and `source` columns, the two reviewed hold classes, a
`# reviewed line N:` line for every line of the list with what the plan made
of it, and the `# wikidata_…` lines (every `wikidata_not_own` row named). A
missing file, another format (formats 1 and 2 included) and another database
all exit 1 before the claim.
Each person's apply locks its rows and its primary's `FOR UPDATE` and re-reads
what the manifest saw (`linkGuardFailure`):

- K1: the tier, no bioguide, and the same claims;
- K1r, a retired link: still `candidate`, no bioguide, still no claim
  (`claims_moved` otherwise), the same retired ids (`retired_moved`), and the
  locked primary still claims each of them (`primary_released`);
- K2: the same seed id and term start;
- K3, a reviewed link: no bioguide, the row still holds its `row_key`, and
  that key is on this row alone (a count under the lock);
- K4: no bioguide, no FEC claim, the same `Q` in the same key and the same
  `metadata.source`;
- the primary: the bioguide it was keyed on, on exactly one row; a
  `primary_reviewed` page row: the same seed id, on one row, and no row of the
  person carries a bioguide.

`--verify` reads each written row back by its person, its kind and its
`evidence_ref`, so a retired link reads back as one.

A link already in place is `already_linked`, so a resumed run re-runs the same
apply. A person left with fewer than two links at the end of its transaction
is removed in it.

**The invariants** (`--verify`, over every link, not only the manifest's):

1. A person holds at most one bioguide.
2. No non-primary link's row carries a bioguide, so no link joins a second
   one.
3. Every person's primary is one of its links, as its one `primary_bioguide`
   or `primary_reviewed` link (cc-377). A `primary_reviewed` person holds no
   bioguide at all.
4. No person has fewer than two links.

**The clone rehearsal (cc-350).** 182 people and 379 links: 182
`primary_bioguide`, 196 `feed_fec_id`, 1 `executive_bioguide` (the vice
president's seed on Vance's Senate row). The holds were 33 `hold_no_primary`
rows over 17 keys:

- the five former members cc-344 holds as `hold_multi`;
- eleven pre-117th members with two stubs and no row;
- `potus_current`, because executive.json gives the current president no
  bioguide.

Every other hold class was 0. The four invariants held, a second dry run
listed nothing to write, and `--candidates` listed 82 pairs.

**The clone rehearsal of K1r (cc-361, format 2, 12-04 00:27–00:58Z).** The
clone holds 108 merge shells over 104 members, each with one retired id that
the member's row claims. The rows read went from 1,259 to 1,366. The plan:
96 new people, 7 existing people extended, and 107 retired links (88 House
stubs, 19 Senate stubs). The holds were unchanged (33 `hold_no_primary` over
17 keys), `hold_retired_unheld` 0, `# mixed_claims` 0. The 108th shell is
LaLota's `f3587a20` (`H0NY02200`). No feed lists that id, so K1r does not
reach it. The apply ran in 1,728 ms: 96 created, 7 extended, 0 refused. The
clone then held 278 people and 582 links (252 people of two, 26 of three).
`--verify` held, a second dry run planned nothing, and its hold rows were
byte-identical.

**Receipts (cc-358, prod at 03:50Z 12-03).** The first nightly after the
apply removed nothing (`scripts/fix1475-read-first-nightly.sql`). People are
still 27 and links 54: `primary_bioguide` 27, `feed_fec_id` 26,
`executive_bioguide` 1. Every person has exactly two links and holds its
primary as a `primary_bioguide` link. The newest link is still the apply's
(05:41:23Z 12-02). `congress_officials` closed `complete` at
21:06:14–21:07:17Z 12-02, with 540 updated and 0 failed. The promotion step
runs inside it and has no row of its own. `congress_legislator_ids_bind`
closed `complete`, and `official_redirects` holds no row since the apply, so
no promotion deleted an `officials` row.

**The weekly read (cc-365, Craig's ruling Z2 of 12-02).** The linker has no
scheduled write. It runs by hand after each manifest change. Between those
runs, three things can move a person: a new FEC id in the feeds, a new merge
shell, or a promotion that deletes a primary row, which cascades its person
away (Tedford's). So the weekly receipts file prints the linker's dry run as
§12, "Person links (FIX-1475): the linker's dry run". The JSON twin carries
it under `person_links`.

- **Where it prints.** The weekly file is the one whose `isWeekly` is true:
  the SUNDAY nominal file, written by the nightly dispatched Saturday at about
  21:00Z (`docs/receipts/2026-12-06.md` is the first). When §1 reads no
  `isWeekly`, a Sunday nominal day counts. A weekday file says nothing.
  `pnpm receipts:daily --person-links` gathers it on any day.
- **What it runs.** The receipts job calls `buildPlan` in-process, on its own
  read-only session (`packages/data/src/scripts/receipts-person-links.ts`).
  That is the three feed GETs, bounded at 60 s together, and the dry run's
  reads (2.8 s on prod at cc-361). It writes no manifest, no sync row and
  takes no claim. The receipts' 15 s cap is set back after the planner's
  120 s. Any failure (a GET, a floor, a timeout, absent tables) is §12's one
  line, and the rest of the file is written.
- **What it prints.** The feeds' `Last-Modified`. The rows, redirects, people
  and links as read, links by kind and the retired ones. The plan's classes,
  `already_linked`, `# single_row` and `# mixed_claims`. **Drift**: every
  `primary`, `link` or `dissolve` row the plan would write, up to 20 and then
  a count; expected 0. The holds by class, diffed against the newest
  `docs/audits/*-person-links-manifest*.tsv` by name: a hold that manifest
  does not list is **new**, and one it lists that the plan no longer has is
  **gone**. A manifest built on another database (a local run diffs against
  prod's) is named as such, and its diff is not drift. **Primaries**: every
  person whose primary `--apply` would refuse today; expected none. The
  check is `primaryFailures`. It names a primary that no longer carries the
  bioguide its `primary_bioguide` link records, and a bioguide on two rows or
  on none.
- **On a drift row, a new or gone hold, or a refused primary**, nothing acts
  by itself:
  1. Run the dry run by hand into `docs/audits/<date>-person-links-manifest-<n>.tsv`.
  2. Review each row's class, evidence and reason. A `primary` and `link`
     pair for a bioguide that had a person usually means a promotion deleted
     its old primary.
  3. Commit the manifest. It becomes next week's baseline, so holds that are
     right read 0 new and 0 gone.
  4. Apply only on Craig's go, then run `--verify`.

  A refused primary is not the linker's to repair: the apply refuses that
  person until the bioguide is on one row again. Find which rows carry it
  first.

**Receipts (cc-363, prod at 05:05–05:08Z 12-05).**

- **The first nightly after cc-361's apply** removed nothing
  (`fix1475-read-first-nightly.sql`). People are 269 and links 561:
  `primary_bioguide` 269, `feed_fec_id` 291, `executive_bioguide` 1. By link
  count, 246 people have two and 23 have three, and none lacks its primary
  link.
  - The newest link is still the apply's, 02:23:13Z 12-04.
  - `congress_officials` closed `complete` 21:06:17–21:07:42Z 12-04, with
    539 updated and 0 failed. `congress_legislator_ids_bind` closed
    `complete`.
  - No `official_redirects` row since 05:41Z 12-02, so no promotion deleted
    a row.
- **The dry run** (05:08:06–05:08:09Z, the three feed GETs, `--out` to a
  scratch file) planned nothing:
  - people 0, links 0, `already_linked` 292, dissolve 0;
  - 1,355 rows read and 15 redirects;
  - the feeds' `Last-Modified` is still 02 Dec 19:24:00Z.
  - Its 34 hold rows (33 `hold_no_primary` over 17 keys, 1
    `hold_retired_unheld`) are byte-identical to
    `docs/audits/2026-12-03-person-links-manifest-2.tsv`'s (md5 `6b59082a…`).
- **Two members show a second profile** (Craig's look, 12-04;
  `scripts/fix1475-read-second-profiles.sql`):
  - Sherrod Brown's second row is `ac03bb85`: `candidate`, Candidate for
    Senator, `S6OH00379`, `fec_bulk_ie`, created 10-17.
  - Eric Swalwell's is `f7a980bf`: Candidate for President, `P00011312`,
    2020 cycle, created 08-02.
  - Neither row is linked. Neither FEC id is listed for its member: K1 takes
    a primary of any tier, and the plan holds no link and no hold under
    B000944 or S001193. The reviewed list gives Swalwell's listed id as
    `H2CA15094` alone.
  - None of the four member rows is a person: their rows are `former`, and
    no listed id reaches another row.
  - Tony Gonzales and Marjorie Taylor Greene have one row each.

**Receipts (cc-374, prod at 23:56Z 12-07; FIX-1475, FIX-1464 open, FIX-1472
recorded).** Read it: `fix1475-read-first-nightly.sql`,
`fix1475-read-second-profiles.sql`, `fix1464-read-day-after.sql`, and
`scripts/fix1472-read-fec-bulk-runs.sql`, which reads the fec-bulk runs'
`inactive_claimants_indexed` and the rows created on an adopted member's id.

- **The first weekly file, `docs/receipts/2026-12-06.md` §12:**
  - people 269 and links 561 (`primary_bioguide` 269, `feed_fec_id` 291,
    `executive_bioguide` 1), already linked 292, drift 0;
  - holds 34 (33 `hold_no_primary` over 17 keys, 1 `hold_retired_unheld`),
    with 0 new and 0 gone against manifest 2;
  - primaries 269 of 269;
  - under Instrument cost, 3 feed GETs in 530 ms and the planner 1,173 ms
    over 6 statements, outside the total.
  - Sections 1–11 read as on the other days. The file's DB total is 5,939 ms
    over 34 statements, against 1,565 / 2,505 / 2,231 ms on 12-05 / 12-07 /
    12-08. Each statement took about 80 ms there (about 40 ms on the others),
    and `sld_coverage` took 2,019 ms (82–128 ms on the others). §12 is not
    in the total.
- **Since the file:** people 269 and links 561, newest link 02:23:13Z 12-04.
  No redirect since, and every person's primary carries its link.
  `congress_officials` (539 updated) and `congress_legislator_ids_bind`
  closed `complete` on each nightly from 12-04 to 12-07. Nothing has drifted.
- **The promoted rows (FIX-1464):** 179, all `former`, inactive,
  `congress_gov`, none updated since 02:28:31Z 12-01. No bioguide is on two
  rows, and no candidate carries a bioguide.
- **The fec-bulk runs since 12-05 20:00Z:** two, both `complete` with
  `inactive_claimants_indexed` 257.
  - 12-05 21:11Z: pac only, 284,941 rows.
  - 12-06 21:13Z → 23:09Z: pac and the 2026 individual files, 4,445,676
    rows.
  - 16 `officials` rows were created since cc-345's apply. None holds any of
    the 177 ids the promoted rows hold, under any key.
  - No promoted row's live id is claimed by another row.
- **The six `(candidate, inactive) KEEPS the slot` lines** of the 12-06
  run's match index are each FIX-1474's class. The inactive row holds the id
  as its own `fec_candidate_id`, and the active row holds it as a
  name-derived `fec_id`.
  - The ids: `H2CA01177`, `H2NJ01138`, `H4FL07137`, `H4IL09090` and
    `H6MT02150`, the clone's five.
  - The sixth, `H8VA05106`, is Thomas Perriello's: an inactive stub created
    10-03 beside his active candidate row.
- **The second profiles:** Brown and Swalwell still have two rows each, the
  second ones unchanged since 11-07. Gonzales and Greene have one each.
- **A day of the person page** (the census, no Postgres): `get_official_page`
  lost 3 renders in the 21 h from 02:59Z 12-07 to 00:00Z 12-08, against 6 in
  the 24 h before. No instrument on this box reads a day of Vercel's runtime
  logs: `vercel logs` holds about an hour and 100 rows. So the middleware's
  `[person-redirects]` lines are unread.

**Receipts (cc-376, the census at 01:21–01:25Z 12-09; Logs API, no
Postgres).** Read it: `pnpm --filter @civitics/data
data:census:cancellations:prod -- --start 2026-12-07T02:59:00Z --end
2026-12-08T02:59:00Z --renders-only`, then the same for the 24 h before.

- **cc-370's first full day** (02:59Z 12-07 → 02:59Z 12-08):
  `get_official_page` lost 3 renders (10:31:18Z, 17:33:21Z and 18:10:24Z
  12-07), against 6 in the 24 h before. None fell in the 3 h cc-374's 21 h
  read did not cover.
  - Its neighbours `official_is_content_bearing` and `officials` lost 0,
    against 1 each.
  - Site-wide: 79 renders lost (92 events), against 87 (99). `data_sync_log`
    accounts for 42 in each window.
- **The `[person-redirects]` lines are still unread.** No instrument on this
  box reads a day of Vercel's runtime logs.

**Receipts (cc-405, Sunday's file `docs/receipts/2026-12-13.md`, generated
22:54:42Z 12-12; FIX-1475 recorded).** §12 as printed:

- Feeds: `legislators-current.json` 539, `legislators-historical.json` 12,232,
  `executive.json` 80; each `Last-Modified` 02 Dec 2026 19:24:00–19:24:02 GMT.
- As read: 1,401 `officials` rows (a bioguide, a seed, or a claim on one of
  1,739 listed ids); 15 `official_redirects`; **282 people**; **595 links**
  (`primary_bioguide` 281, `feed_fec_id` 291, `executive_bioguide` 1,
  `reviewed` 18, `feed_wikidata_id` 3, `primary_reviewed` 1); 265 retired
  links.
- Plan: primary 0, link 0, dissolve 0, `hold_no_primary` 32,
  `hold_retired_unheld` 1, every other hold 0. Already linked 313; single-row
  listings 308; mixed claims 0.
- Reviewed list (K3): link 18, never 11, hold 4 lines; the 18 link lines plan
  `already_linked`. Wikidata (K4): 0 new links (the 3 `feed_wikidata_id` links
  stand); 6 own-key listings with no bioguide row; `wikidata_not_own` 18.
- **Drift 0. Holds 33** (32 over 16 keys, 1 over 1 key) against manifest 4:
  **0 new, 0 gone.** **Primaries 282 of 282.**
- People and links equal cc-378's after-apply (282 and 595), so no one is new
  since 12-08.

**The reviewed list (K3, cc-377, Craig's ruling 1a of 12-07).** The file is
`packages/data/src/pipelines/congress/person-links-reviewed.tsv`, beside the
planner, so the linker and the weekly read open the same file from the repo
checkout. Its first line is `# format: person-links-reviewed/1`, then a header
and one tab-separated line a pair: `verdict`, `primary_key`, `row_key`,
`evidence_url`, `reviewed_on`, `note`.

- **The keys are source keys, never a row id or a name.** `bioguide:<id>` is
  `source_ids.congress_gov`; `fec:<id>` the row that authoritatively claims
  the id (`authoritativeClaims`, never a retired id); `plum:`, `nomination:`,
  `wikidata:` and `seed:` are `source_ids.plum_id`, `.congress_nomination_id`,
  `.wikidata_id` and `.official_seed_id`. A key resolves when exactly one row
  holds it. A primary key is `bioguide:` or `seed:`.
- **`link`** joins the row key's row to the primary key's person as
  `reviewed`, its ref `reviewed <reviewed_on> <row_key> <evidence_url>`.
  First match wins: `hold_no_primary` (the primary key on no row or two) →
  `hold_reviewed_unresolved` → `hold_cross_bioguide` (the row carries a
  bioguide, or the feeds list its `fec:` id for another bioguide) →
  `hold_other_person` → `link`. No tier test: an executive row is `elected`.
- **A `seed:` primary** (X1a, the president) makes the seed row the person's
  page, linked `primary_reviewed` with the line's ref, only when no row of the
  person carries a bioguide. K2's `hold_no_primary` on that seed row goes once
  a line makes it a page row.
- **`never`** plans nothing, and a key (K1, K1r, K2, K4) that would link the
  pair it names is `hold_reviewed_never`. **`hold`** plans nothing: the pair
  is not decided. `--candidates` leaves out every pair a line names and every
  row a key links now, and counts both (`named_by_list`, `linked_by_keys`).
- **The order** (D7): K1, K1r, K2, K4, then the list. A line whose row a key
  already links to the same person is `already_linked`; a row a key held
  stays held (`earlier_key` in its `# reviewed line` comment).
- **Adding, changing or removing a line is a commit**, and the next dry run
  plans it. A malformed line (a bad key, a bad date, a missing URL on a `link`
  line, a pair named twice, a row key on two `link` lines) exits 1 naming the
  line before any GET, read or claim, in every mode, and is §12's one error
  line in the weekly file.
- **Undoing a link is one DELETE** of its `official_person_links` row; a
  person left under two links is a `dissolve` on the next apply. Change the
  line to `never` in the same commit, or the next apply writes it again.

**The Wikidata key (K4, cc-377, ruling 2a as Cowork narrowed it).** For a
listing whose bioguide is on exactly one row, a row links as
`feed_wikidata_id` (ref `<file> <bioguide> id.wikidata <Q>`) when it carries
no bioguide and no authoritative FEC claim and its OWN source key equals the
listing's `id.wikidata`: `source_ids.wikidata_id` on a row whose
`metadata.source` is `wikidata_agency_leadership`. agency-leadership's insert
is the one writer of that key; no update path writes it, and a name recovery
maps the `Q` in memory only. A `Q` on any other row decides nothing and is
named in the manifest (`wikidata_not_own`). Holds: `hold_cross_bioguide` (the
`Q` listed for two bioguides), `hold_other_person`, `hold_reviewed_never`. A
listing whose own-key row has no bioguide row is counted
(`# wikidata_no_primary:`), not listed.

- **Why not `plum_id`** (cc-377 read 2). plum-book's Phase 3a inserts a row
  with `plum_id` (a `usplum-…` hash or a `Q…`), and Phase 3b writes `plum_id`
  onto a row it matched BY NAME (`resolvePlumNameMatch` drops only sitting
  members), replacing any it held. Another source's row keeps its creator's
  `metadata.source`, but a plum_book row re-keyed by Phase 3b keeps
  `plum_book`, so `metadata.source` cannot tell a created `Q` from a name's.
  A `Q` in `plum_id` is therefore never decisive; a pair it suggests is a
  reviewed line's to make.

**The clone rehearsal of K3 and K4 (cc-377, 12-08 02:57–02:59Z).** The held
kinds applied, then the dry run (built 02:57:40Z), `--apply` (sync row
02:57:56–02:57:57Z, 36 inserted), `--verify` and a second dry run.
14 people created and 6 extended, 36 links (`primary_bioguide` 13, `reviewed`
18, `feed_wikidata_id` 4: Haaland, Rubio, Zeldin, Zinke; `primary_reviewed`
1), 0 refused; every one of the 18 lines `link`; 5 own-key listings with no
bioguide row (Clinton, Kerry, Noem, Pompeo, Sessions); `wikidata_not_own` 0.
The second dry run planned nothing. On the dev server, Sanders' page lists
his 2016 campaign with "Linked by review on 2026-12-07" and an fec.gov link;
Zeldin's lists both EPA rows, each with its own reason; the president's seed
row lists his campaign stub, and the stub's URL answers one 307 to the seed
row and settles at 200. The undo deleted exactly the 36 links and 14 people
the apply wrote and ran the revert: 278 people, 582 links and both
definitions as before.

**Prod's dry run (cc-377, 03:02Z 12-08, read-only).**
`docs/audits/2026-12-08-person-links-manifest-3.tsv`: 13 people to create
and 34 links (`primary_bioguide` 12, `primary_reviewed` 1, `reviewed` 18,
`feed_wikidata_id` 3), every line `link`. K4 links Rubio, Zeldin and Zinke;
Haaland's member has no bioguide row on prod, so hers is one of 6 own-key
listings counted. 18 `Q`s decide nothing, every one a `plum_id`: 2 on
plum_book rows, 3 on wikidata_agency_leadership rows (Noem, Rubio and
Zeldin, beside their own `wikidata_id`), 12 on FEC rows and 1 on a
nomination row. Holds: 32
`hold_no_primary` (33 in manifest 2; the president's seed row is a page row
now) and 1 `hold_retired_unheld`. `docs/audits/2026-12-08-person-links-candidates-3.tsv`:
61 pairs left of manifest 2's 95, every one a member with no bioguide row;
32 named by the list, 2 whose row K4 links now. Nothing is applied until the
held kinds are pushed (`supabase/held/fix1475_person_link_kinds.sql`, its
revert `scripts/fix1475-revert-person-link-kinds.sql`): prod's CHECK refuses
`primary_reviewed` and `feed_wikidata_id` today, and the weekly §12 prints
these 34 rows as drift until then.

**Receipts (cc-378, prod, Craig's go of 12-08 ~04:10Z).**

- **The push:** class P, under the gate's claim 04:11:51.800–04:11:54.352Z
  12-08 (2.6 s; the gate opened on its first poll, census pass). Two files,
  in order:
  - `20261208000000_fix1475_person_link_kinds.sql`, cc-377's held file moved
    by one `git mv`, its SQL unchanged. Its read-back NOTICE: six kinds, one
    page-row link a person over `primary_bioguide` and `primary_reviewed`,
    561 rows.
  - `20261208001000_fix1453_delete_refs_with_no_proposal.sql` (§The
    bill-details walker).
  - Head `20261208001000`, 592 migrations. At 04:12:06Z the CHECK and the
    index read exactly as the file's read-back words them.
- **The manifest:** `docs/audits/2026-12-08-person-links-manifest-4.tsv`,
  built on prod at 03:37:46Z. Its 67 rows are byte-identical to manifest 3's.
  Only `built_at`, two feeds' `Last-Modified` (19:24:00 → 19:24:02) and the
  executive ETag differ.
- **The apply** ran 04:12:16.9–04:12:27.3Z under the script's own claim. The
  sync row `b027d60b` ran 04:12:20.819–04:12:26.823Z and is complete: 34
  inserted, 0 failed, 5,532 ms.
  - It created 13 people and extended 6 (Bennet, Booker, Gillibrand,
    Hickenlooper, Moulton, Zinke), with 0 removed and 0 refused.
  - It wrote 34 links: `primary_bioguide` 12, `primary_reviewed` 1 (the
    president's seed row `9c39e82d`), `reviewed` 18 and `feed_wikidata_id` 3
    (Rubio `913c2128`, Zeldin `809a4f14`, Zinke `3df053e0`).
  - Before: 269 people and 561 links (`primary_bioguide` 269, `feed_fec_id`
    291, `executive_bioguide` 1). After: 282 people and 595 links
    (`primary_bioguide` 281, `feed_fec_id` 291, `executive_bioguide` 1,
    `reviewed` 18, `feed_wikidata_id` 3, `primary_reviewed` 1). The newest
    link is 04:12:26.57Z.
  - `--verify` held, with 34 of 34 rows read back and the four invariants. A
    second dry run (04:12:44Z) planned nothing: `already_linked` 313, every
    one of the 18 lines `already_linked`, and its 33 hold rows byte-identical
    to manifest 4's.
  - `--candidates`: 61 pairs (38 executive rows, 23 presidential stubs), the
    same 61 rows as `docs/audits/2026-12-08-person-links-candidates-3.tsv`.
- **Undoing one of these links:**
  - A `reviewed` or `feed_wikidata_id` link is one DELETE of its row:
    `DELETE FROM public.official_person_links WHERE official_id = '<record id>';`.
    In the same commit, change its reviewed line to `never` (for a K4 link, add
    a `never` line for the pair), or the next apply writes it again. A person
    left under two links is a `dissolve` on the next apply.
  - The president's person (`primary_reviewed`) goes by its two links, the
    seed row's and the campaign stub's, in one statement:
    `DELETE FROM public.official_person_links WHERE person_id = '2229ba4c-4f7a-4554-9fab-2889d2756a76';`.
    The next apply dissolves the person row (0 links); `DELETE FROM
    public.people WHERE id = '2229ba4c-…'` instead takes the row and both
    links by the cascade. Change or remove reviewed line 24
    (`seed:potus_current` → `fec:P80001571`) in the same commit.

**Prod (cc-439, the four siblings, Craig's go of 12-19 ~07:08Z).** cc-428's
adopts (§Former members' rows, 12-17) gave Inhofe, Mullin, Romney and Sinema
each a bioguide row and left each one's second stub unwritten (R2′). K1
joins them. No code changed.

- **The manifest:** `docs/audits/2026-12-19-person-links-manifest-5.tsv`,
  format 3, built on prod at 07:06:34.085Z (1,400 rows read, 15 redirects).
  The feeds' `Last-Modified` was Thu 17 Dec 2026 13:49:13 GMT.
  - The plan: 5 people and 10 links (`primary_bioguide` 5, `feed_fec_id` 4,
    `feed_wikidata_id` 1), dissolve 0, already linked 313.
  - The fifth person is Haaland. Her adopt (cc-428) gave her member a
    bioguide row, so K4 links her DOI row `5ae9a401` to `9c8e881a`. At
    cc-377 she was one of 6 own-key listings with no bioguide row; now 5.
  - Craig chose `go — everything`, so the apply had no `--only`.
- **The apply** ran 07:09:37.9–07:09:43.2Z under the script's own claim. The
  sync row `f797016b` ran 07:09:40.964–07:09:42.678Z and is complete: 10
  inserted, 0 failed, 1,249 ms. It created 5 people and extended none, with 0
  removed and 0 refused. No dispatcher tick and no other sync row fell inside
  the span. The nearest tick, 52912 `nothing_due`, was at 07:09:00Z.

  | member | person | the primary (`primary_bioguide`) | the record joined |
  |---|---|---|---|
  | Inhofe `I000024` | `fb63edfd` | `864b9770`, `S4OK00083` | `658195bc`, `H6OK01102` (`feed_fec_id`) |
  | Mullin `M001190` | `925eacde` | `2d4b9674`, `S2OK00186` | `6cf209a4`, `H2OK02083` (`feed_fec_id`) |
  | Romney `R000615` | `be473cfb` | `d80048d6`, `S8UT00176` | `c38782bf`, `S4MA00143` (`feed_fec_id`) |
  | Sinema `S001191` | `c0576ac3` | `9d0d8222`, `S8AZ00197` | `b22ae238`, `H2AZ09019` (`feed_fec_id`) |
  | Haaland `H001080` | `bc79bc67` | `9c8e881a`, `H8NM01331` | `5ae9a401`, `Q54860790` (`feed_wikidata_id`) |

  - Before: 282 people and 595 links (`primary_bioguide` 281, `feed_fec_id`
    291, `executive_bioguide` 1, `reviewed` 18, `feed_wikidata_id` 3,
    `primary_reviewed` 1).
  - After: 287 people and 605 links (`primary_bioguide` 286, `feed_fec_id`
    295, `executive_bioguide` 1, `reviewed` 18, `feed_wikidata_id` 4,
    `primary_reviewed` 1). That is 256 people of two links and 31 of three.
    Retired links are still 265, and every person holds its primary link.
  - `--verify` held: 10 of 10 rows read back, and the four invariants. A
    second dry run (07:09:55Z) planned nothing, with already linked 318. Its
    23 hold rows are byte-identical to manifest 5's.
- **The holds that left:** 10 of manifest 4's 33 rows. Eight are the four
  members' (now linked). The other two are Menendez's (`M000639`): one row
  carries his bioguide now, and the son's row no longer claims `H2NJ13075`
  (FIX-1480), so his listing reaches his own row alone. The 23 left are
  `hold_no_primary` 22 over 11 keys (Andrews, Bachmann, Flake, Gardner,
  Hostettler, Heller, Hanabusa, McSally, Poliquin, Underwood, Young) and
  `hold_retired_unheld` 1 (Ruiz). None is new.
- **The look** (Craig, asked 07:15:47Z, six minutes after the apply, each
  URL loaded twice): "as expected". Mullin's page
  `/officials/2d4b9674-f759-44db-a8f2-0d6842012470` lists his House
  candidacy as a record, and `/officials/6cf209a4-4db8-4d99-96df-0c2a0e56dc15`
  lands on his page.

#### The person page and its 307 (cc-370)

**The page.** A linked person's page is the primary row's `/officials/[id]`
(the row `people.primary_official_id` names). It lists every linked record
under **Records**. Each row shows its role, place, dates (the term, or the FEC
cycle for a candidacy) and its own figures. It also shows its source and why it
is linked, read from `evidence_kind` / `evidence_ref` (`linkReasonParts`). From
cc-377: a `reviewed` record says "Linked by review on <date>, by this record's
<key>" with its evidence as an outbound link (http or https only; anything
else prints as text); a `feed_wikidata_id` record names the feed file, the
bioguide and the Wikidata id; a `primary_reviewed` page row reads as the
page's own record. A ref that does not parse prints as stored.

- When two or more records hold money, one line under the rows gives their sum.
  It is labelled as a sum across those records.
- The header's role line is the first record in that order, so Vance's page
  reads Vice President. Every tab, and every money figure in the header, is the
  primary record's own, and its label names that record.
- The page reads the person with one PostgREST request, by the link's primary
  key: `app/officials/_lib/get-official-person.ts`. For an unlinked row that
  request reads 2 buffers. On a person's page a second read takes the other
  records' figures from `official_homepage_stats_mv`.
- The pure rules (order, wording, sum, header, the redirect pairs) are
  `apps/civitics/src/lib/person-records.ts`.

**The 307.** `/officials/<other record>` answers **307** to
`/officials/<primary>#record-<other record>`. The middleware sends it before
the page renders. The source is `src/lib/person-redirects.ts`, a second list in
the FIX-1278 retired-official redirect's shape:

- It reads `official_person_links` (the rows that are not `primary_bioguide`)
  with each person's `primary_official_id`, once per isolate per hour, and
  again 60 s after a failed read.
- It fails open: on a failure the record's page renders as before.
- Its log prefix is `[person-redirects]`. At cc-370 it held 292 rows, under the
  1,000-row cap; the resolver logs when a read reaches the cap.
- The retired-official 308 is asked first and wins.
- A record whose primary is itself someone else's record is left out of the
  list, so no redirect chains. Read 8 found 0 such rows on prod.
- **`?record=1` skips the 307**, so a record's own page (its donors, its
  sources) stays reachable. Each Records row links there. That page renders as
  before, plus one line naming the person. Its canonical is the person's page
  on every render.

**Undoing a link.** Delete the link row, one statement, as `service_role` or
`postgres`:

```sql
DELETE FROM public.official_person_links WHERE official_id = '<record id>';
```

- The page drops the row on its next render (`revalidate = 300`).
- The 307 stops within the list's hour, on each isolate as its list expires.
- A person left with one link renders as an unlinked row, with no Records
  section. The linker dissolves it on its next run (`dissolve`).
- The redirect is temporary (307) because a link can be undone and a person's
  primary can change.

#### One result a person (FIX-1488), on since 2026-12-22 (cc-386, cc-391, cc-450)

**On prod since 02:18:17Z 12-11. The readers shipped 12-11 (cc-393, below).
The switch is on since 01:17:28Z 12-22 (cc-450, "The switch on prod", below).**
The index's content changes at the next `refresh-derived-mvs-daily`, due
06:00Z 12-22. The index's state (FIX-1496) is on prod since 07:22:13Z 12-12
(cc-400, "The index's state, pushed", below).
Before the readers, a collapsed index would have lost people: the typeahead
matched `display_name` only, and "adam schiff" does not match "Adam B. Schiff".

**The push (cc-391), two files, each its own transaction.** cc-386 held one
file; cc-391 split it, because `supabase db push` applies a file in one
transaction and an `ALTER TABLE` holds ACCESS EXCLUSIVE to the commit, which
would have kept every search read out for the index's scan.

| file | what | lock | on prod |
|---|---|---|---|
| `20261210001000_fix1488_1_person_search_columns.sql` | `alt_names text`, `also_records text[]` and their comments; read-back | ACCESS EXCLUSIVE on `entity_search_index`, under `lock_timeout 5s` | `ALTER TABLE` 5.7 ms |
| `20261210002000_fix1488_2_person_search_rows.sql` | a "file 1 first" guard; the partial trigram index on `alt_names`; `person_search_rows()` and the four bodies; grants; read-back | SHARE on the table for the index's scan (writers wait, readers do not), under `lock_timeout 5s`, held to the commit | `CREATE INDEX` 357.9 ms |

- Both files ran inside one gated claim, 02:18:16.699 → 02:18:18.176Z
  (1.5 s). Neither lock wait was hit. The gate opened on its first poll, with
  no blocked token.
- Head `20261210002000` / 596. The five md5s: `rebuild_entity_search_index`
  `57b6eef5…`, `get_browse_page` `6320e493…`, `get_browse_facets`
  `10304175…`, `get_sitemap_official_ids` `e82d8293…`, `person_search_rows`
  `ff84f212…`.
- `scripts/fix1488-read-push-premises.sql` is the push's read. It returns one
  read-only `jsonb_pretty` row (the md5s, grants, table size, locks, the
  rebuild, the browse answers and the sitemap). Before (01:27:02Z) and after
  (02:18:25Z):

  | read | before | after |
  |---|---|---|
  | columns / indexes on the table | none / 11 | both / 12 |
  | heap / total | 129 MB / 408 MB | the same |
  | officials in the index; stamp | 33,202; `refreshed_at` 06:03:09Z 12-10 | the same |
  | `rows_with_alt_names` / `rows_with_also_records`; switch | 0 / 0; absent | the same |
  | `get_browse_page('official', '{}', 'adam schiff')` | `86bdc4d6…`, 0 rows | the same |
  | `get_browse_page('official', '{}', 'schiff')` | `c7b52125…`, 2 rows | the same |
  | `get_browse_facets('official', '{}', 'adam schiff')` | `ecd4a919…`, total 0 | the same |
  | `get_sitemap_official_ids(2500)` | 2,500 ids: 56 linked records that are not a page row, 61 page rows | 2,500 ids: 0 and 73 |
  | locks on the table that are not AccessShare | none | none |

- The first daily rebuild on the new body is `refresh-derived-mvs-daily`'s
  next run, about 06:03Z 12-11. With the switch absent it writes today's rows,
  and both new columns stay NULL.

**The switch.** `pipeline_state` key `search_index_person_rows`. On is exactly
`{"enabled": true}`; absent or anything else is off. `rebuild_entity_search_index()`
reads it once per run, so a change lands on the next daily rebuild
(`refresh-derived-mvs-daily`, by 06:00Z). No migration writes the key. Off, the
rebuild writes today's rows byte for byte: no line of the live body is removed,
and both new columns are NULL.

**What a person's row carries, switch on.** A row linked to a person leaves the
index. The person gets one row under the page row's id, written when any of
its records passes the officials block's `WHERE` (a merge shell never does).
`public.person_search_rows()` derives it with the rules in
`apps/civitics/src/lib/person-records.ts`:

- the page row's name, photo, party, committees, figures and sort keys (no sum
  across records);
- `secondary_label` is the header record's role, the first record in G3's
  order, with `Former ` in front only when no record is held now and the page
  row is inactive. `status`, `chamber`, `jurisdiction_level` and `state` come
  from that record too;
- `also_records` names every record but the header record, the page's way
  ("Candidate for Senator, 2024"), shells included;
- `alt_names` holds the other records' names that differ from the page row's.
  `get_browse_page` and `get_browse_facets` match it beside `display_name`,
  and the page row's JSON carries `also_records` only when it is set.

Two changes are not behind the switch: the two readers' `OR alt_names` match
(NULL until the switch is on), and `get_sitemap_official_ids`, which lists a
linked row's page row in its place, once.

**The readers (cc-393).** The line is `alsoLine` in
`apps/civitics/src/lib/person-records.ts`: "also: A · B", then "+N more" (R3a).
A row with no `also_records` renders as before.

| reader | what it reads | at the deploy | with the switch on |
|---|---|---|---|
| `/api/browse/typeahead` (the search box, the investigations picker) | `entity_search_index`; kind `official` matches `display_name` OR `alt_names`, with the value double-quoted by `quotedFilterValue` (`src/lib/search/postgrest-filter.ts`); it selects `alt_names, also_records` | the same rows as before | one row a person, the also line under the label |
| the explorer (`/search` cards, ledger, sidebar) | `get_browse_page`'s row JSON; `BrowseRow.also_records` is absent when unset | as before | the also line under the label; in the ledger, on the label's line (a fixed-row-height window) |
| `/officials` | `officials` (since cc-501 the office-holders by source and tier, or one state's with its legislators; since cc-505 without the judges that have no `fjc_nid` and the `legistar:sfgov` rows, `leftOutAs`: `src/lib/officials-directory-read.ts`) and every `official_person_links` row with its person's page row (`officials:directory-links`, one request for ~600 rows, beside the list read) | one card a person (`directoryPersonCards`, R5): the page row when it is in the list, else the person's first record there (since cc-501 a former or selected record is added only when its person holds no office in the list); "+N records"; the profile link opens the person's page | the same: it does not read the index |
| `/api/graph/search` | `officials` without merge shells (`source_ids-><key> IS NULL` for FIX-939's three keys); `official_person_links` for the 20 matched ids | shells gone; a linked record's subtitle names it ("Candidate for Senator, 2024"); a person's rows together in G3's order (R6a, no collapse) | the same: it does not read the index |

A failed links read leaves the directory and the picker as they were. On the
clone, 14 of the directory's first 1,000 cards leave and 15 kept cards carry
"+N records".

**The clone is ON (cc-400), on FIX-1496's body.** It holds the switch row and
an index rebuilt at 04:59:41Z 12-12 on `fd45f82f…`: 360,087 rows, 33,119
officials, 278 person rows. cc-393 had put it back OFF because
`search-index-former-members.test.ts`, "every former row is…", went red with
the switch on: it counted index rows that read `active` over an inactive
`officials` row, and Vance's one row does (his page row is the ended Senate
record; his label and status come from the vice presidency, G8, by design).
cc-400 changed that case: a person's row (`also_records` set) is read against
`person_search_rows()` (status and label equal, chamber NULL when the person is
former), and every other row keeps the per-official asserts. The data suite is
green with the switch on.

Put it back OFF (`--local` only):

```bash
node scripts/db-query.mjs --local "DELETE FROM public.pipeline_state WHERE key = 'search_index_person_rows'"
node scripts/db-query.mjs --local --timeout 15min "SELECT public.rebuild_entity_search_index()"
```

Switch it on again:

```bash
node scripts/db-query.mjs --local "INSERT INTO public.pipeline_state (key, value) VALUES ('search_index_person_rows', jsonb_build_object('enabled', true))"
node scripts/db-query.mjs --local --timeout 15min "SELECT public.rebuild_entity_search_index()"
```

`jsonb_build_object('enabled', true)` is the same value as `'{"enabled": true}'`
(the rebuild compares as `jsonb`), with no quotes inside quotes for the shell.
The switch on prod, at Craig's go, as cc-391 wrote it:
`INSERT INTO public.pipeline_state (key, value) VALUES ('search_index_person_rows', '{"enabled": true}')`.
Since cc-450 that INSERT is `scripts/fix1488-switch-on.sql`, run behind the
class-P gate. Its rollback is `scripts/fix1488-switch-off.sql`.

**The switch on prod (cc-450).** On since 01:17:28Z 12-22, on Craig's go.
The write changed no search result. The first rebuild that reads the key on
is `refresh-derived-mvs-daily`'s next run (`by 0 6 * * *`, due 06:00Z 12-22).

- **The write.** `scripts/fix1488-switch-on.sql`, through `db-query --prod
  --call --yes-i-mean-prod --timeout 30s` behind `session:wait-for-gate:prod`
  (started 01:17:14Z, at a `:17` start minute).
  - The gate opened on its first poll: `ok=true` at 01:17:16.950Z after
    0.3 s, `blocked_tokens []`. The census passed (2 renders, ratio 1.01,
    floor 6; edge 1 of 1,700).
  - The claim ran 01:17:22.457Z → 01:17:28.405Z, 5.9 s. Of that, 5 s was
    db-query's abort window.
  - The NOTICE: `[fix1488] search_index_person_rows on; people 287, links
    605; applies at the next rebuild_entity_search_index`.
  - No `dispatch_log` tick and no `data_sync_log` `skipped` row fell inside
    the claim. The ticks either side were 55099 (01:17:00Z) and 55098
    (01:15:00Z), both `nothing_due`.
  - The row's `updated_at` reads 01:17:28.072588Z.
- **The two files.** Each is one transaction under `lock_timeout 5s` and one
  `DO` block. Neither names another key, and neither calls the rebuild.

  | file | the write | guard | read-back |
  |---|---|---|---|
  | `fix1488-switch-on.sql` | the one `INSERT`. Present and `{"enabled": true}`: NOTICE "already on", no write. Any other value: RAISE, nothing written | the five md5s, one function a name | the row reads exactly `{"enabled": true}`, and the body's own line over it reads true |
  | `fix1488-switch-off.sql` | the one `DELETE`, when the row reads the switch's value. Absent: NOTICE "already off". Any other value: RAISE | none: it runs whatever the bodies are | the key is absent, and the body's line reads false |

  `packages/data/src/__tests__/fix1488-switch.test.ts` pins both files' text.
  On the clone, inside a rolled-back transaction, it runs: off → on → on again
  ("already on") → a foreign value, which both files refuse → off twice. A
  wrong pin makes the on file RAISE with nothing written. The clone ends ON,
  as it began.
- **Prod's premises.** `scripts/fix1488-read-switch-premises.sql` read prod at
  23:50:04Z 12-21 (0.9 s), and again at 01:17:47Z 12-22. The second read
  differed from the first in the switch row alone.
  - The five md5s are the pins: `fd45f82f…`, `6320e493…`, `10304175…`,
    `e82d8293…`, `ff84f212…`.
  - **People and links.** 287 people and 605 links: `feed_fec_id` 295,
    `primary_bioguide` 286, `reviewed` 18, `feed_wikidata_id` 4,
    `executive_bioguide` 1, `primary_reviewed` 1.
  - **`person_search_rows()`** returns 287 rows, and all of them qualify.
    - 279 are active and 8 former.
    - All 287 carry `also_records`, and 244 carry `alt_names`.
    - 6 have a header record that is not the page row: D'Esposito,
      B. Williams, Haaland, Vance, Zeldin and Rubio. Haaland joined the five
      cc-397 read when cc-439 linked her.
  - **Anomalies: none.** No person lacks a page row in `officials`. Every
    page row is among its own links. No row has an empty label or fails to
    qualify. No page row is linked to another person.
  - **The index.** Stamp 06:04:25Z 12-21: 33,437 officials, and 0 rows carry
    `also_records` or `alt_names`.
  - **With the switch on**, 52 results leave: other records of 49 people
    (`feed_fec_id` 30, `reviewed` 18, `feed_wikidata_id` 3,
    `executive_bioguide` 1; 0 shells). 0 rows enter. 287 page rows become
    the person's row in place. The index's officials then read 33,385
    (33,437 − 52).
    - Read from `officials` as they are now, the rebuild would write 33,506
      rows switched off, and 33,454 on. The 69 between 33,437 and 33,506
      are rows that changed after the 06:04Z rebuild.
    - `fix1488-read-person-search-rows.sql` (23:50:52Z) agrees:
      `would_leave` 52 across 49 people, and 0 page rows missing.
  - **The clone beside it:** 278 people, 582 links, 278 person rows, and
    one header that is not the page row (Vance). cc-428's and cc-439's
    people are prod's alone.
- **What the search box will print** after the rebuild. `also` is `alsoLine`'s
  rule over `also_records`. Vance's, Haaland's and Mullin's rows were worked
  by hand from their records and equal the page header.

  | person | name | label | also |
  |---|---|---|---|
  | Schiff `S001150` | Adam B. Schiff | Senator | Candidate for Senator, 2024 · Candidate for Representative, 2024 |
  | Vance `V000137` | J.D. Vance | Vice President of the United States | Senator |
  | Gallego `G000574` | Ruben Gallego | Senator | Candidate for Representative, 2024 |
  | Rubio `R000595` | Marco Rubio | Head of DOS | Senator · Candidate for President, 2024 |
  | Inhofe `I000024` | James M. Inhofe | Former Senator | Candidate for Representative |
  | Mullin `M001190` | Markwayne Mullin | Former Senator | Candidate for Representative, 2024 |
  | Romney `R000615` | Mitt Romney | Former Senator | Candidate for Senator |
  | Sinema `S001191` | Kyrsten Sinema | Former Senator | Candidate for Representative, 2024 |
  | Haaland `H001080` | Debra A. Haaland | Head of DOI | Representative |

  - Haaland's DOI record reads `is_active` true with no `term_start`, so her
    row reads active, as her page header does.
  - Inhofe's and Romney's candidacies carry no cycle, so their names have
    none.
  - Today `get_browse_page('official', '{}', 'adam schiff')` returns 0 rows.
- **The rebuild it waits on.** The last five dailies all started at 06:03Z
  (12-17 → 12-21), `complete`. Their search units took 130.4, 135.1, 133.2,
  131.2 and 126.3 s. Every `dispatcher_hold` instant is past (landing
  05:44:55Z and ramp 06:44:55Z, both 12-21). Monday's nightly ended at
  21:17:00Z 12-21 and set no new hold.
- **Owed** (FIX-1488 stays open until both are recorded, after 08:00Z 12-22):
  - The first daily after the switch: its search unit `complete` on
    `fd45f82f…`, with its seconds beside the five above. Officials in the
    index equal to 33,437 − 52 + 0, give or take that night's change in
    `officials`; `rows_with_also_records` 287; `'adam schiff'` returns
    exactly Schiff's page row. Read it with both read files.
  - Craig's look on prod.
- **Switch it off** (Craig's word only), from the PRIMARY's `packages/data`:
  `pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1488-switch-off.sql"`.
  Before the rebuild has run, that leaves nothing changed. After it, the next
  rebuild writes every row back.

**The first daily (cc-452).** Read on prod at 01:18:43–01:18:46Z 2026-12-23 with
`fix1488-read-switch-premises.sql` and `fix1488-read-person-search-rows.sql`.
Every line held, Craig's look read "all as expected", and FIX-1488 closed.

| read | expected | read |
|---|---|---|
| the five md5s | `fix1488-switch-on.sql`'s pins | equal |
| the switch | `{"enabled": true}`, 01:17:28.072588Z 12-22 | the same |
| the daily after it | started after the switch, `complete` | 06:03:00.079 → 06:06:00.495Z 12-22, `complete`; none running |
| its search unit | beside 126.3 / 131.2 / 133.2 / 135.1 / 130.4 s | **130.1 s** |
| the stamp | after the switch | 06:03:12Z 12-22, 399,004 rows |
| rows with `also_records` | 287, the people | 287 (244 with `alt_names`) |
| still to leave / to enter | 0 / 0 | 0 / 0 |
| officials in the index | within 150 of what a rebuild would write now | 33,454 against 33,487: 33 written since |
| `adam schiff` | Schiff's page row alone | 1 row, `26876d52…` |
| the nine named rows | each as `search_prints` | nine of nine equal in label, status and also line |
| anomalies | none | every list empty |
| the person read | `would_leave` 0, page rows missing 0 | 0, 0 |

- The index went from 33,437 officials to 33,454. The 52 results left, and 69
  officials rows that had changed since the 12-21 rebuild came in. cc-450's
  `from_officials_now` had read exactly 33,454.
- **Craig's look**, about 01:30Z 12-23, at the search box (`adam schiff`,
  `vance`, `mullin`, `haaland`), `/search?q=schiff`, `/officials` and the
  graph's picker: "all as expected".
- Haaland's row reads "Head of DOI" because it takes its linked record's label.
  That record is one of 19 agency heads of the Wikidata source that read active
  on prod, none with a start date (`scripts/read-agency-heads-active.sql`).

**Reverts, in order.**

1. Switch off: `DELETE FROM public.pipeline_state WHERE key =
   'search_index_person_rows';`, on prod as `scripts/fix1488-switch-off.sql`
   behind the gate (cc-450). The next rebuild restores every row.
2. FIX-1558's revert (`scripts/fix1558-revert-search-level.sql`, cc-504) puts
   FIX-1496's body (`fd45f82f…`) back, then FIX-1496's
   (`scripts/fix1496-revert-search-index-state.sql`, cc-400)
   puts file 2's body (`57b6eef5…`) back. Its guard admits `fd45f82f…` or
   `57b6eef5…`. The next rebuild writes `state` from the key alone again.
3. `scripts/fix1488-revert-person-search-rows.sql`: the four old bodies behind
   md5 guards, then `DROP FUNCTION public.person_search_rows()`. The columns and
   the index stay. Its guard admits only `57b6eef5…` or `7fde9dce…`, so it
   follows step 2.
4. FIX-1478's revert (`scripts/fix1478-revert-search-index-former-members.sql`)
   can only follow step 3. Its guard admits `rebuild_entity_search_index`
   `7fde9dce…` (FIX-1478's body, which step 3 restores) or the body before it,
   and refuses `57b6eef5…`.

**The read.** `scripts/fix1488-read-person-search-rows.sql` returns one
read-only `jsonb_pretty` row and runs before and after the push. It reads the
new columns through `to_jsonb(e)`. Prod at 03:06Z 12-10 (cc-391 read it
again at 01:27Z and 02:18Z 12-11: the same counts):

- the four md5s equal the clone's, with no new column, key or function;
- 282 people and 595 links;
- 47 other records are in the index today (0 shells), the results the switch
  takes out; 0 page rows are missing from the index;
- 5 people have a header record that is not their page row: Vance, Rubio,
  B. Williams, Zeldin and D'Esposito.

**The clone rehearsal (cc-386, 12-10 03:12–03:25Z).**

| step | rows | time | what it showed |
|---|---|---|---|
| A, live body | 360,284 | 191.8 s cold (`_conn` probe 103.8 s) | |
| B, held body, switch absent | 360,284 | 77.0 s | equal to A in every old column, every row of every kind; new columns NULL; facet counts and the `adam schiff` answers byte for byte |
| C, switch on | 360,087 | 48.1 s | 197 rows left, each a linked other record; 0 people with no row; 0 unlinked rows moved |
| D, switch deleted | 360,284 | 48.1 s | equal to A |
| reset, live body warm | 360,284 | 44.5 s | |

- "adam schiff" found the two candidacies under A and Schiff's page row alone
  under C, with both candidacies in `also_records`.
- The page read for "schiff" kept `entity_search_index_name_trgm`, in a
  BitmapOr with the new `alt_names` index.
- The sitemap's first 2,500 held 59 other records under A and 0 under C.
- The held file applied in about 1 s, the index build included. The
  rehearsal's details are in the cc-386 report.
- Since cc-391 the clone carries both migrations for good, and the switch is
  absent there too.

**Receipts (cc-397, prod at 02:41:16–02:41:26Z 12-12, behind cc-348's gate at
02:41:00Z; FIX-1488 is open, so nothing is recorded).** Read it:
`scripts/fix1488-read-push-premises.sql` and
`scripts/fix1488-read-person-search-rows.sql`.

- **The first daily rebuild on body `57b6eef5…`** was
  `refresh-derived-mvs-daily`'s run at 06:03Z 12-11. It ran 06:03:00.120 →
  06:06:26.408Z, `complete`, 13 of 13 units. Its `rebuild_entity_search_index`
  unit took **153.1 s**:

  | daily | unit seconds | body |
  |---|---|---|
  | 12-08 | 176.3 | the one before |
  | 12-09 | 153.9 | the one before |
  | 12-10 | 169.1 | the one before |
  | 12-11 | **153.1** | `57b6eef5…` |

- **The index after it.**
  - 33,202 officials, as before.
  - The stamp's `refreshed_at` is 06:03:10Z 12-11 (06:03:09Z 12-10 before),
    with 396,300 rows (396,247 before).
  - `rows_with_alt_names` 0 and `rows_with_also_records` 0; the switch row is
    absent.
  - Heap 129 MB, total 408 MB, 12 indexes. No lock but AccessShare, and no
    rebuild running.
  - The five md5s are the pushed ones, and each function's grants equal file
    2's read-back. Head is `20261211002000` / 598 (FIX-1317's two files have
    landed since).
- **Search beside cc-391's after-read (02:18:25Z 12-11):**

  | read | cc-391, after the push | cc-397 |
  |---|---|---|
  | `get_browse_page('official', '{}', 'adam schiff')` | `86bdc4d6…`, 0 rows | the same |
  | `get_browse_page('official', '{}', 'schiff')` | `c7b52125…`, 2 rows | `23e534d7…`, 2 rows |
  | `get_browse_facets('official', '{}', 'adam schiff')` | `ecd4a919…`, total 0 | the same |
  | `get_sitemap_official_ids(2500)` | `2710f582…`: 0 linked records that are not a page row, 73 page rows | the same |

  - The 'schiff' md5 moved, and the rows stayed at 2. This is the day's new
    figures: each row carries `amount_cents`, `connection_count` and
    `activity_at`, which the rebuild rewrites. Adam B. Schiff's index row reads
    `activity_at` 21:06:36Z 12-10, which is after the 06:03Z 12-10 rebuild that
    cc-391 read.
  - The read does not return the rows, so which other figure moved is not
    known.
- **The person read equals cc-391's after the push.**
  - 282 people and 595 links.
  - 47 other records are in the index (0 shells), across 44 people. 0 page rows
    are unlinked or missing from the index.
  - The same five header records: Vance, Rubio, B. Williams, Zeldin and
    D'Esposito.
  - `alt_names` and `also_records` are null on Schiff's, Vance's and Gallego's
    rows.
  - `official_content_ids` holds 9,494 ids, 179 of them linked records that
    are not a page.

**Receipts (cc-405, prod at 08:09:59–08:10:16Z 12-13, behind cc-348's gate at
08:09:37Z; FIX-1488 is open, so nothing is recorded for it; FIX-1496 is
recorded and closes).** Read it: `scripts/fix1488-read-push-premises.sql`,
`scripts/search-index-read-state-gap.sql` and
`scripts/fix1496-read-state-change.sql`.

- **The dailies of 12-12 and 12-13.** Both `complete`. FIX-1496's push
  (07:22:13Z 12-12) fell between them, so 12-12 is the last on `57b6eef5…` and
  12-13 the first on `fd45f82f…`:

  | daily | start → end (UTC) | status | search unit | body |
  |---|---|---|---|---|
  | 12-11 | 06:03:00.120 → 06:06:26.408Z | complete | 153.1 s | `57b6eef5…` |
  | 12-12 | 06:05:00.404 → 06:08:20.160Z | complete | 147.8 s | `57b6eef5…` |
  | 12-13 | 06:03:00.186 → 06:06:16.399Z | complete | **153.9 s** | `fd45f82f…` |

- **The index after the 12-13 daily.**
  - 33,228 officials (33,202 on 12-11 and 12-12).
  - The stamp's `refreshed_at` is 06:03:11Z 12-13, with 397,326 rows and
    `conn_seconds` 27.7 ("entity_connections changed since the stats arm last
    banked").
  - `rows_with_alt_names` 0 and `rows_with_also_records` 0; the switch row is
    absent.
  - Heap 129 MB, total 401 MB, 12 indexes. No lock but AccessShare, no long
    statement, no rebuild running. Head `20261212001000` / 599. The five
    functions' grants equal the asserted values.
  - Search: 'schiff' `3d475eec…`, 2 rows (the day's figures and the new state
    moved its md5); 'adam schiff' `86bdc4d6…`, 0 rows; its facets
    `ecd4a919…`, total 0; the sitemap's 2,500 `2710f582…`, 73 page rows and 0
    linked records that are not a page.
- **The state gap, before and after:**

  | read | sitting members' rows | state NULL in the index |
  |---|---|---|
  | cc-392, 12-11 | 539 | 234 |
  | cc-400, 04:51Z 12-12 | 538 | 233 |
  | **cc-405, 08:10Z 12-13** | **538** | **0** |

  - The officials' own `metadata->>'state'` is still unset on 233 of the 538
    (FIX-1496 changed what the index reads, not the rows).
  - `fix1496-read-state-change.sql` reads `would_move` 0 and
    `sitting_state_null` 0 in the index. 5,803 index rows still read NULL, as
    cc-400 read 3 said they would: 5,751 on the `country` row, 41 on a city,
    and the 11 Franklin rows the synthetic guard keeps NULL.

#### The index's state (cc-392)

**The search index has no state for 234 of prod's 539 sitting senators and
representatives** (45 senators, 189 representatives). The explorer's State
filter and facet (`get_browse_page` / `get_browse_facets`, on `e.state`) leave
them out. The directory and the person page read `jurisdictions` and are
right. Read it: `scripts/search-index-read-state-gap.sql`, prod at 01:43:09Z
12-11.

- **Why.** `rebuild_entity_search_index` writes `entity_search_index.state`
  from `officials.metadata->>'state'` alone. Only the FEC bulk writers set
  that key: 305 sitting members have it (`fec_bulk_cn` 288, `fec_bulk_ie` 17).
  The body already joins `oj` (`officials.jurisdiction_id`), but only for
  `jurisdiction_level`. Both officials statements of FIX-1488's body (the
  page-row statement and the person-row one) take the key the same way.
- **The 234.** Each points at a jurisdiction whose `short_name` is two
  capital letters: 231 states, 1 federal district, 2 territories. Of the 305
  rows that have the key, 0 differ from that `short_name`. No sitting member
  carries `metadata.state_abbr` or `metadata.district`.
- **Former members.** 2 of 183 have no key, both Senators, and they read
  `state` NULL too.
- **The index.** 6,039 of 33,202 official rows read `state` NULL.
  - Among sitting members (`primary_source` congress.gov), that is 189 of 438
    House rows and 45 of 101 Senate rows.
  - The first ten senators by name are Schiff, Armstrong, Alsobrooks, King,
    Cassidy, Schumer, Coons, Grassley, Booker and Lummis.
  - Schiff, Schumer, Cruz, Durbin and Warnock are among them. Gallego reads
    `AZ`, from FEC bulk metadata.
- **Other officials.** 5,803 active rows have no `congress_gov` id and no
  key, nearly all of them FEC candidates. Of these, 5,751 point at the
  country (`short_name` `US`), 41 at a city and 11 at a state. A fallback to
  `short_name` therefore needs a type guard, or 5,751 rows would read `US`.
- **Who else reads the key** (the cc-392 report has the whole list):
  - The graph's legacy state group (`graph/group/route.ts:444`) and the
    treemap's state filter with no gb (`graph/treemap/route.ts:454`) filter on
    `state` OR `state_abbr`.
  - `graph/my-representatives` and `profile/districts` filter on `state_abbr`,
    which no sitting member has.
  - These print `metadata.state` with no fallback: `graph/entities`,
    `graph/matrix`, the entity detail (`search/entity`), the AI profile prompt
    (`officials/[id]/summary`) and the AI summary input
    (`ai-summaries/index.ts`).
  - FIX-550 moved the group route's gb path onto `jurisdictions`, and the
    treemap's `deriveState` falls back to `short_name`.
- **The clone** (Cowork's read of 04:30Z 12-10, and this file at 01:27Z 12-11)
  read 248 of 537 (47 and 201), 2 of 186 former members, and 0 differ.
- **The fix is a later prompt on `rebuild_entity_search_index`.** It must
  decide:
  - the `COALESCE` to the jurisdiction's `short_name` and its type guard;
  - both officials statements;
  - which value wins if a row's key ever differs from its `short_name`;
  - the readers above.

#### The index's state, pushed (FIX-1496, cc-400)

**On prod since 07:22:13Z 12-12, as `20261212001000_fix1496_search_index_state_from_jurisdiction.sql`
(class P, one `CREATE OR REPLACE`, no row).** `rebuild_entity_search_index`
is `fd45f82f…` (was `57b6eef5…`). The index changes at the next
`refresh-derived-mvs-daily` (about 06:03Z 12-13); FIX-1496 stays
open until that run is read (cc-405).

- The gate opened at 07:22:08Z after 300.3 s and 6 polls. Each poll was
  blocked by `d:cron-job-budget-watchdog`, whose window rolled 10 minutes
  ahead each time. The census passed (4 renders, ratio 2.02, floor 6).
- The claim ran 07:22:13.037 → 07:22:14.088Z (1.1 s). The guard's NOTICE read
  `57b6eef5…` and the read-back's `fd45f82f…`.
- `scripts/fix1488-read-push-premises.sql`, after (07:22:21Z) against before
  (06:31:18Z, after the 12-12 daily):
  - moved: the md5 and the head (`20261212001000` / 599);
  - unchanged: the grants, the officials count (33,202), the stamp
    (`refreshed_at` 06:05:21Z 12-12), the three browse answers, and locks on
    the table (none).

**The two lines.** The officials statement's `o.metadata->>'state',` and the
person statement's `h.metadata->>'state',` each became the rule, with `h.` in
the second (its `oj` is already the header record's jurisdiction):

```sql
    COALESCE(
      CASE WHEN oj.type::text IN ('state', 'federal_district', 'unincorporated_territory')
                AND oj.is_synthetic IS NOT TRUE
           THEN NULLIF(btrim(oj.short_name), '') END,
      NULLIF(btrim(o.metadata->>'state'), ''),
      NULLIF(btrim(o.metadata->>'state_abbr'), '')),
```

No other line of the body moved (`fix1496-search-index-state.test.ts` pins it
as a line multiset, and evaluates the rule from the file's text on planted
rows in both aliases).

**What the next daily writes on prod** (`scripts/fix1496-read-state-change.sql`,
04:51:53Z 12-12, over the officials statement's 33,202 rows):

| change | rows |
|---|---|
| NULL → a value | **236**: Representative on a `state` 186, Senator on a `state` 44, Representative on an `unincorporated_territory` 2, on the `federal_district` 1 (233 sitting members); former Senators on a `state` 3 |
| a value → another value | 0 |
| a value → NULL | 0 |
| an empty-string key | 0 |
| a value that is not two capital letters | 0 |
| unchanged | 32,966 |
| still NULL | 5,803: 5,751 on the `country` row, 41 on a `city`, 11 on the synthetic State of Franklin (`FR`: 9 Delegate, 1 Delegate (Speaker), 1 Governor) |

The index read before the push: 233 of its 538 sitting members' rows read
state NULL; 236 rows would move, all NULL → a value.

**A person's row** (only with the switch on, which is off on prod) reads its
header record's state. Prod's five people whose header is not their page row
all have their header on the `country` row, so their row reads state NULL, as
it would have on `57b6eef5…` (the header's key is NULL too):

| person | page row | page row's state | header | person row's state |
|---|---|---|---|---|
| Anthony D'Esposito | Representative (inactive) | NY | Inspector General, Department of Labor | NULL |
| Brandon Williams | Representative (inactive) | NY | Under Secretary for Nuclear Security | NULL |
| J.D. Vance | Senator (inactive) | OH | Vice President of the United States | NULL |
| Lee M. Zeldin | Representative (inactive) | NY | Head of EPA | NULL |
| Marco Rubio | Senator (inactive) | FL | Head of DOS | NULL |

**The switched-on rebuild, timed on the clone** (360,087 rows each time it is
on; `node scripts/db-query.mjs --local --timeout 15min "SELECT public.rebuild_entity_search_index()"`):

| run | body | switch | wall | `_conn` stage | beside it |
|---|---|---|---|---|---|
| cc-386 C | `57b6eef5…` (held) | on | 48.1 s | | alone |
| cc-393 | `57b6eef5…` | on | 6 min 15 s | | cc-396's and cc-398's builds |
| cc-393 put back | `57b6eef5…` | off | 75.8 s | | |
| cc-400 run 1 | `57b6eef5…` | on | **219.4 s** | 124.7 s (`stats_table`) | 0 other active backends |
| cc-400 run 2 | `fd45f82f…` | on | **70.7 s** | 3.3 s (`stats_table`) | 0 other active backends |

Run 1's extra 120 s is the `_conn` stage (`ec_stats_table_currency()`'s
fingerprint probe and the stats read), not the body: outside `_conn` the two
runs took about 95 s and 67 s. Prod's daily unit, switch off: 153.1 s (12-11), 147.8 s (12-12).

**Reverts, in order (from cc-504).** `scripts/fix1558-revert-search-level.sql`
puts `fd45f82f…` back first. Then `scripts/fix1496-revert-search-index-state.sql`
puts file 2's body (`57b6eef5…`) back; its guard admits `fd45f82f…` or
`57b6eef5…`. `scripts/fix1488-revert-person-search-rows.sql`'s guard admits
only `57b6eef5…` or `7fde9dce…`, so the order is FIX-1496's, then FIX-1488's,
then FIX-1478's. Nothing on prod is reverted without Craig.

#### The index's level: the District and the territories (FIX-1558, cc-504)

`jurisdiction_level` comes from the jurisdiction's type, in four CASEs of
`rebuild_entity_search_index` (officials, a person's one row, jurisdictions,
institutions). Until `20261227001000` they knew `country`, `state` and the
local types, so everything on a `federal_district` or an
`unincorporated_territory` had no level and the State filter left it out: the
District's mayor, five governors, Puerto Rico's legislature, the councils.
Both types now read `state`. The House delegates stay `federal`: their level
comes from the body they sit in. Body `fd45f82f…` → `534ce69e…`;
`fix1558-search-level.test.ts` pins it.

On the clone's daily of 02:51:06Z 12-27, 115 of the 358,526 rows there before
and after changed level, each from none to `state`: 94 officials, 15
institutions and 6 jurisdictions, all in the six places.

**What prints it.** The LEVEL column of `/search`'s table. On the place's own
row it prints the place's type ("Federal district", "Unincorporated
territory"), which the row carries
(`apps/civitics/src/lib/browse/level-label.ts`). An official's or an
institution's row does not carry the type of place, so there it prints State.
The State filter, its count and "Same level: State" name the filter.

**On prod** the first daily on the new body (06:03Z 12-27, the search unit
124.4 s) gave a level to all 102 officials there who had none: Puerto Rico 82,
the District 16, and the governors of American Samoa, Guam, the Northern
Marianas and the Virgin Islands. The six places and their 21 institutions read
`state` too. No official in the index is without a level.

#### An official's state (cc-396, FIX-1498)

**An official's state is `officialState()`**
(`packages/db/src/official-state.ts` since cc-409, exported from
`@civitics/db` and re-exported by `apps/civitics/src/lib/official-state.ts`,
where the app's other helpers stay). It returns the jurisdiction's
`short_name` when the jurisdiction's type is `state`, `federal_district` or
`unincorporated_territory`, else `metadata.state`, else
`metadata.state_abbr`, else null. The jurisdiction wins when the two differ
(Craig, 12-10). A read selects `OFFICIAL_STATE_EMBED`
(`jurisdictions!jurisdiction_id(short_name, type)`) beside the columns it
prints.

- **`metadata.state` is an FEC bulk key, not a sitting member's state.** On
  the clone (12-11) it is on 18,802 of 18,806 active FEC rows and on all 7,467
  openstates legislators. Only 289 of the 537 sitting members carry it (prod:
  305 of 539, above). `metadata.state_abbr` is on 3 rows in all, and
  `metadata.district` on no sitting member. A filter on either key drops the
  rest, and a printer on it prints nothing.
- **A sitting member is `sittingMembers()`:** active, `role_title` exactly
  `Senator` or `Representative`, and a `congress_gov` key. A title match
  (`ILIKE '%Senator%'`) also takes in active rows on a state jurisdiction:
  Candidate for Representative 12,608, State Representative 5,393, Candidate
  for Senator 2,817 and State Senator 1,972. The exact title alone also takes
  in 8 openstates legislators (6 Representative, 2 Senator).
- **The district is `districtNumber(district_name)`.** Of the 437
  Representatives, 424 read `District N`, 12 have none and 1 reads `04`. The
  12 are the single-seat states and the delegates: AK, DE, ND, SD, VT, WY, DC,
  AS, GU, MP, PR and VI. No state mixes numbered and unnumbered seats.
  `profile/districts` answers `at_large: true` for those 12, and the picker
  then saves the state with no district.
- **Moved by cc-396:**
  - `graph/my-representatives` returns all of the state's sitting Senators.
    It also returns the Representative whose district is `home_district`, or,
    with no district, the state's only one.
  - `profile/districts` lists the state's district numbers.
  - The graph's legacy state group (`graph/group`, no gb) and the treemap's
    state filter with no gb now match the state's jurisdictions OR either key.
    On the clone this widened TX 1,516 → 1,532, CA 1,584 → 1,599 and WA
    495 → 497. Every added row was a sitting member.
  - `graph/entities`, `graph/matrix` and the entity detail (`search/entity`)
    print `officialState()`.
- **Moved by cc-404:**
  - **A sitting member's chamber is `officialChamber()`** (same file). A
    sitting member (active, a `congress_gov` key) titled exactly `Senator`
    reads `senate`, exactly `Representative` reads `house`. Any other row
    reads `metadata.chamber`, else null. No row on the clone carries
    `metadata.chamber` (12-12), so `graph/matrix` and `search/entity` printed
    null for every member; they print this now. The `congress_gov` key keeps
    the 8 openstates legislators with the exact titles out of the federal
    vocabulary. The treemap's own `chamber` field (its row builder) still
    read the title alone and labelled those 8 `senate` / `house` until
    cc-409 (below).
  - **The treemap's `deriveState`** calls `officialState()` first, then the
    FEC candidate id, which `VALID_STATES` still checks. For TX, CA and WA,
    the same rows and the same md5 of `id:state` before and after. Across all
    33,238 active officials 11 differ: Franklin's officials, `""` → `FR`. The
    rule's answer is not checked against `VALID_STATES`, because that would
    turn the 3,335 presidential candidates' `US` into `""`.
- **Moved by cc-409:**
  - **The two AI inputs read the rule.** `officials/[id]/summary/route.ts`
    prints `State: ${officialState(row) ?? "Unknown"}`, and
    `ai-summaries/index.ts` (`fetchOfficials`) sets `state: officialState(row)`.
    Each officials select carries `OFFICIAL_STATE_EMBED`. The rule moved to
    `@civitics/db` so the pipeline in `packages/data` reads the same one; the
    app file re-exports it, and the app's state tests pass unchanged. This is
    cc-404's change as it built it, landed on Craig's ruling of 12-12.
    - On the clone, the route's `State:` line for Adam B. Schiff, Austin Scott
      and Nanette Diaz Barragán read `Unknown` before and `CA`, `GA`, `CA`
      after. The pipeline's work list (49 rows) read `Unknown` on 20 before
      and on 0 after; Barragán's line there reads `CA` too.
    - **No version bump: `official:profile` stays `2026-09-20`.** What makes
      a stored summary stale is `ai_summary_cache.prompt_version` for the
      pair (`ai-prompt-versions.ts`), and that file asks for a bump on a
      change of a prompt's wording. This changes an input's value, not the
      wording, so it regenerates nothing by itself: a stored summary written
      from `State: Unknown` stays until it is regenerated for another reason.
      A bump would re-buy every stored `(official, profile)` row. By the
      route's own accounting (`calculateCostUsd`, Haiku 4.5 at $1 / $5 a
      million tokens, `max_tokens` 200) a row costs at most about 0.13 cents;
      the route's monthly cap is 400 cents, and the pipeline takes at most 50
      officials a run. The clone holds 0 such rows; cc-405 counts prod's.
    - **The producers still differ on lines this does not touch.** `Votes on
      record` is a count of the member's `votes` rows in the route and
      `aggregateOfficialStats`' rollup in the pipeline (2,560 against 2,506
      for Barragán), and the donor lines read `official_homepage_stats_mv`
      and `get_official_donor_rollup`. Filed, not fixed: FIX-1509.
  - **The treemap's `chamber` field reads `officialChamber()`,** else the
    title as before (`graph/treemap`'s row builder; its select gains
    `is_active`). On the clone (12-13, no governing body), one row changed:
    Mike Murphy, an openstates legislator in NH titled `Representative`,
    `house` → `Representative`, in the unfiltered top 500. TX, CA and WA
    (500, 500 and 497 rows) changed none, because none of the 8 sits there.
    No member of Congress's chamber changed. A governing body's cohort reads
    the same helper, so a state chamber's 8 read their title there too.
- **Left as they are:**
  - **Two readers that cc-392's A6 did not list:**
    `initiatives/_lib/milestones.ts:122` filters on `metadata->>state` (with
    `metadata->>level`, which no active official carries: FIX-1507), and
    `pipelines/elections/index.ts:182` reads `metadata.state` as a state code.
  - `claude/status/_lib/sections.ts:714`, which counts the gap.
- **FIX-1496** (cc-400) writes the index's `state` with this rule, and one
  difference more (Q2): a synthetic jurisdiction's `short_name` is not a
  state. Franklin's 11 officials (the State of Franklin, `FR`) read `state`
  NULL in the index, so the explorer's State filter lists real states only.
  `officialState()` still prints `FR` for them; nothing in the app changed.

#### A user's districts (cc-407, FIX-1508)

**A user's districts are `readUserDistricts()`**
(`apps/civitics/src/lib/user-districts.ts`), in one order. First come the
user's live constituent grants on jurisdictions (`isGrantActive`: active and
unexpired). Else the `user_preferences` pair (`home_state`, `home_district`)
the Desk's picker saves. Else none. `home_jurisdiction_id` is not read.

- **From the grants:**
  - The congressional district's row gives the state (`metadata.state_abbr`,
    else the parent's `short_name`) and the House number (`metadata.district_id`).
    `00` (the six at-large states), `98` (DC's delegate) and a missing id read
    `at-large`.
  - With no congressional grant, a grant on a `state`, `federal_district` or
    `unincorporated_territory` row gives the state alone.
  - Grants that give no state fall through to the pair.
  - The `upper` row gives `upperId` and the `lower` rows give `lowerIds`. A
    point can sit in two lower districts: on the clone, Manchester, NH is in
    Hillsborough 24 and Hillsborough 41.
- **Verification neither writes nor clears the pair.** The grants win while
  they are live. When they lapse, the pair is read again.
- **`graph/my-representatives` reads it,** through `readUserRepresentatives()`
  (same file). This supersedes cc-396's `home_district` read above.
  - Federal: the state's sitting Senators and the House member, by cc-396's
    helpers.
  - State, only when the districts come from grants: active officials whose
    `metadata->>district_jurisdiction_id` is the upper or a lower id, the read
    `/districts/[id]` uses. On the clone, all 7,371 officials so linked are
    openstates legislators whose `org_classification` is that chamber. Eight
    of them carry the plain title `Representative` or `Senator`, so no title
    filter is applied.
  - Each rep carries `level` (`federal` first), and the response carries
    `source` (`grants` | `preferences` | `none`).
  - A state legislator carries the null alignment shape. No state roll is
    stored, so `compute_alignment_score` is not called for one.
  - The Desk server-renders the same two reads for a user with live grants.
- **The graph's YOU node** (`/graph` with no focus, `GraphPage`) draws one
  alignment edge to each rep the route returns. For the clone's verified
  Washington user that is YOU joined to six: Maria Cantwell, Patty Murray,
  Emily Randall, Deb Krishnadasan, Adison Richards and Michelle Valdez.
  - The alignment edges are the YOU node's own layer. `ForceGraph` hides an
    edge whose type is off in `view.connections`, and a node whose every edge
    is hidden. **A preset keeps the current `alignment` entry**
    (`applyPreset`, FIX-1508, cc-409); the YOU row's toggle and the Alignment
    type's toggle own it. Before, 13 of the built-in presets switched it off,
    Follow the Money among them. That preset is the empty state's Force card,
    which shows while the route answers (about 3 s on prod), so one click
    there left YOU alone beside the Senate group, for a pair user's three as
    for the grants user's six.
  - **A rep with no compared votes reads as no data.** The edge's ratio is
    the RPC's only when `totalVotes > 0`. `compute_alignment_score` returns 0
    over 0 votes for a user with no positions, which read "0% misaligned"
    with an accent edge. The YOU row now reads "No data" and the edges are
    muted, as a state legislator's null already drew.
  - **A signed-in visitor waits on one line, not the cards** (cc-412). From
    mount until the route settles (reps, `configured: false`, a 401, an
    error) or 8 s pass (`REPS_WAIT_MS`), an empty canvas draws the ghost graph
    and "Loading your representatives…", and no preset card. A route that
    settles with no reps brings the empty state back as before. One that
    answers after 8 s still draws the YOU node.
    - The server HTML is one CDN-cached copy for every visitor, so it still
      carries the cards. They show, not yet clickable, from first paint until
      hydration: 0.65–0.79 s on the clone's `next start`.
  - **A visitor with no session cookie makes no call to the route.** The read
    is `hasSessionCookie()` (`apps/civitics/src/lib/session-cookie.ts`) on
    `document.cookie`: no request, and no supabase-js on `/graph`.
    `createBrowserClient().auth.getSession()` would have added 57 kB to the
    page's 264 kB first load.
    - The YOU card reads signed-out at once, where it waited on the 401.
    - `session-cookie.test.ts` pins the cookie name against the installed
      `@supabase/ssr`. The middleware gates its own `getUser()` on an `sb-`
      cookie the same way.
  - **`?timing=1` times the route's stages** for that request, in whole
    milliseconds, in the order they run. Each stage needs the one before it.
    - `auth_ms`: `cookies()` and `auth.getUser()`, one GoTrue round trip.
    - `districts_ms`: `readUserDistricts`, the grants and the pair together,
      then the granted jurisdictions.
    - `reps_ms`: `readUserRepresentatives`, the Senators, the House members and
      the state legislators together.
    - `alignment_ms`: one `compute_alignment_score` call per federal member,
      all together.
    - `total_ms`: the handler, end to end. An answer that ends early carries
      the stages it reached and `total_ms`.
    - Without the parameter the answer is byte-identical.
    - Not counted: the middleware before the handler (the Upstash rate-limit
      check, and a second `getUser()` when the request carries an `sb-`
      cookie), a cold start, and the network. On the clone the browser's wall
      was 160–253 ms against a `total_ms` of 74–125.
    - **On prod** (Craig, 2026-12-13 00:03 PST, signed in, one paste, so a
      cold start may be in it): auth 226, districts 482, reps 1,399,
      alignment 325, total 2,431 ms. The clone's were 51–91, 4–25, 14–25,
      4–8 and 74–125.
      - That paste ran in Vercel's `iad1` (Washington, D.C.), with the
        database in `us-west-2` (Oregon), so every stage crossed the country
        (cc-416: `vercel inspect` on the production deployment;
        `apps/civitics/vercel.json` named no `regions`).
      - **The functions run in `pdx1` (Portland, AWS `us-west-2`) since
        `dpl_fSAUJdyvdCeDdF5hhjKQd6FpCmvY`**, 2026-12-14 01:13Z, built from
        `c87137aa`: `"regions": ["pdx1"]` in `vercel.json` (FIX-1515,
        cc-417). `vercel inspect <url> --format=json` lists 424 of its 429
        functions `deployedTo: ["pdx1"]`. The other five are the middleware
        and the two `opengraph-image` routes with their `.rsc`, in all 19
        regions, as before.
      - Vercel's regional pricing pages for `iad1` and `pdx1` match on every
        row: Fluid Active CPU $0.128 an hour, Provisioned Memory $0.0106 a
        GB-hour (read 2026-12-13).
      - The limiter's Upstash host names no region, and no file does. Its
        middleware check does not move. The send-link server action's two
        checks (`app/auth/actions.ts`, one `Promise.all`) now call it from
        `pdx1`. The three `/api/claude/status` routes count in memory, not in
        Upstash.
      - The revert is deleting the line in a new commit; the next untagged
        push deploys the functions back to `iad1`. The timing after the move
        is owed under FIX-1515.
      - The one-wave stages took 226 ms (auth) and 325 ms (alignment).
        Districts' two waves took 482. The reps stage is also one wave, and
        it took 1,399.
  - **The reps wave's three `officials` reads scan the whole table on the
    clone** (FIX-1513, cc-416). Each is a sequential scan of 2,460 pages
    (37,197 rows), all from memory: 14.6, 16.3 and 16.5 ms. No index covers
    `role_title`, `source_ids->>'congress_gov'` or
    `metadata->>'district_jurisdiction_id'`. The district read is the one
    `/districts/[id]` runs.
    - **Prod, before the indexes** (cc-418, 2026-12-15 02:42:21–24Z; each
      plan file run twice, one after the other). Prod's planner walks
      `officials_is_active`, not a seq scan: every one of the 33,313 active
      rows, 2,639–2,721 buffers, which is every page of the 2,590-page
      (21.2 MB, 39,468-row) heap.

      | read | first run | second run |
      |---|---|---|
      | Senators | 802.0 ms, hit 2,796, read 0 | 14.4 ms, hit 2,789 |
      | Representatives | 16.4 ms, hit 2,809, read 0 | 14.1 ms, hit 2,807 |
      | district link | 88.8 ms, hit 2,639, read 82 | 15.2 ms, hit 2,721 |

      - The district read's 82 blocks from disk were all the InitPlan's
        `jurisdictions` lookup (73 ms). No `officials` block came from disk.
      - The Senators' first run spent 788 ms in the `officials` walk with
        every buffer a hit. That was not Postgres reading from disk. The box
        carried 494 MB of swap at 02:40Z, and a swapped-out shared buffer
        still counts as a hit. That is a reading, not a measurement.
      - **What it says about the reps wave.** Warm, each read was 14–15 ms on
        prod, and the three run together. So of the wave's 85–123 ms on `pdx1`
        (Craig's pastes, 12-13 18:14 PST), about 15 ms was the scans. The
        1,399 ms of 12-13 00:03 PST (`iad1`) was not the scans either.
    - **Two partial indexes since 2026-12-15 02:47:17–18Z** (FIX-1513,
      cc-418; `20261215002000_fix1513_officials_read_indexes.sql`, class P,
      plain builds under `lock_timeout 5s`):
      - `officials_district_link_idx ((metadata->>'district_jurisdiction_id'))
        WHERE is_active AND (metadata->>'district_jurisdiction_id') IS NOT
        NULL`: 450,560 bytes on prod. It serves the legislative read here,
        every `/districts/[id]` view and `/api/districts/holders`' district
        read.
      - `officials_sitting_role_idx (role_title) WHERE is_active AND
        (source_ids->>'congress_gov') IS NOT NULL`: 16,384 bytes. It serves
        `readSittingMembersOfState`. A `jurisdiction_id` column took no part
        in cc-416's plans, because the embed's `LATERAL … LIMIT` keeps the
        planner driving from `officials`.
      - The push's claim lasted 1.3 s, CLI connect included. The CLI prints
        no per-statement time. On the clone the builds took 22.5 and 14.2 ms.
      - After, on prod (02:47:26–29Z), second runs: Senators 0.50 ms (Index
        Scan on the role index, hit 250), Representatives 1.27 ms (Bitmap
        Index Scan, hit 581), district link 0.61 ms (Bitmap Index Scan on the
        district index, hit 89). First runs: 0.93, 1.71 and 1.67 ms.
      - **Revert:** `scripts/fix1513-revert-officials-read-indexes.sql`, two
        `DROP INDEX IF EXISTS` under the same `lock_timeout`, through the
        gated path. Run it on Craig's word only.
    - **PostgREST (14.4) sends each read as a named prepared statement.**
      Every value is a bind parameter, the JSON keys included
      (`metadata->>$2`), so these indexes match only in a custom plan.
      - **Counted through PostgREST on the clone** (cc-418 D5): 40 calls of
        the real `readUserRepresentatives` (WA, LD 26, CD 6), one after
        another. `idx_scan` rose 80 on each index and `seq_scan` on
        `officials` rose 0, so the plan cache stayed custom.
      - The district index counts 2 a call because Postgres 17 counts one
        btree search per id in the `= ANY` array. A one-id read counts 1.
      - The counters showed only 56 and 55 two seconds after the calls. A
        backend that flushed under 1 s earlier holds its counts for up to
        10 s (`PGSTAT_IDLE_INTERVAL`), so read them 15 s or more after.
      - `packages/data/src/__tests__/fix1513-officials-read-indexes.test.ts`
        pins the dependence. Under `force_generic_plan` the prepared district
        read falls back to `officials_is_active` with `metadata->>$2` as a
        filter.
- **"I moved".** After its matched upserts, `POST /api/auth/verify-constituent`
  ends the user's other live `constituent` / `jurisdiction` grants whose target
  the new address did not match.
  - An ended grant gets `status = 'expired'` and `expires_at = now()`, plus one
    `grant_events` row: `event = 'ended_on_reverification'`, `actor_id` NULL,
    `metadata = {evidence_id}`.
  - It is not `revoked`: nothing was taken away for cause. The 02:00 UTC
    sweep's event is `expired`.
  - `reconcileConstituentGrants()` decides what is kept, added and ended. An
    inconclusive result returns before this step, and an empty match ends
    nothing.
  - A past constituent mark is stamped when it is written, so ending a grant
    changes none: a comment's, position's or statement's
    `constituent_jurisdiction_id`, or a signature's `verification_tier`. The
    only SQL that reads the live grant for a mark is the three writers
    (`submit_comment`, `set_entity_position`, `submit_statement`).
- **An unverified pick is the state and the congressional district.** State
  legislators come with verification (Craig, 12-11).
  - The picker saves each pick at once: one PUT, a "Saved" mark, no button.
  - It resets the district only when the state changes after mount, so a saved
    pair shows on a reload.
  - It lists AS, GU, MP, PR and VI. `profile/districts` answers `at_large`
    for them, and each has a sitting delegate.

### The official → bill vote edge (FIX-1409)

**Prod is on this rule since 2026-11-18 (cc-288).** `20261117000000` was pushed
alone as a class-P push (claim 02:33:29.650Z → 02:33:30.888Z; head 562, arms
`efb7d5f6…` / `0c9c5fa6…`). The one `_votes_full()` merge ran under its own
claim 02:53:26.579Z → 02:56:10.677Z (164.1 s, db-query's 5 s abort pause
included):

```
prod  [votes_full] merge: deleted 11125 / retyped 34076 / updated 67766 / inserted 0 / untouched 415443
clone [votes_full] merge: deleted 10728 / retyped 33482 / updated 63907 / inserted 0 / untouched 410005
```

Prod's line equals the read-only predicted merge to the row (34.8 s; the merge
took ~4.5× that). Vote edges went from 528,410 (all 0.500) to 517,285, and the
`EXCEPT ALL` against the rule read 0 / 0. Prod's 11,125 deleted were 10,093
pairs left with only `other` rolls plus 1,032 orphan Senate edges (FIX-1422).
The graph route's procedural filter still stood then; FIX-1433 (cc-295) replaced
it with the edge's own tier.

The votes arms of the EC rebuild keep one `vote_yes` / `vote_no` / `vote_abstain`
edge per (official, bill). Which roll decides it:

- **Tiers.** `public.vote_question_class(q)` classes a question `final`,
  `advance` or `other`. `final` is `passage-questions.json`'s `house`, `senate`,
  `nomination` and `veto_override` keys. `advance` is its `advance` key: cloture,
  the motion to proceed, the motion to discharge (a yes moves the measure on).
  Everything else is `other`: amendments, table, recommit, the previous
  question, points of order, the Senate's bare `On the Motion`. The JSON is the
  source; a test holds the SQL literals equal to its five keys, and
  `voteQuestionClass()` (`bill-status.ts`) is the TS twin. `isPassageQuestion()`
  and bill status read `house` + `senate` only.
- **Only federal rolls are classed.** `public.vote_roll_class(q, roll_call_id)`
  applies the question's class to `<year>-house-<n>` and
  `senate-<congress>-<session>-<n>` ids. Any other collector's roll (Legistar, a
  state body) is `final`.
- **The pick.** The member's `final` rolls if any, else their `advance` rolls,
  else no edge. Inside a tier: `voted_at DESC`, then the roll number (the
  trailing integer of `roll_call_id`) DESC, then `id DESC`. `voted_at` is
  a date in practice (46 of 983,626 clone rows carry a time of day), so the
  roll number is what orders a vote-a-rama day.
- **The edge.** `strength` 0.500 for a final edge, 0.250 for an advance edge.
  `evidence_ids = ARRAY[<the deciding vote>]`, `occurred_at` its date, no
  metadata.

**`rebuild_entity_connections_votes_full()` is a merge.** It builds the set once,
then deletes the edges whose pair left the set, replaces the ones whose type
changed (delete, then insert; never an UPDATE of a key column), updates the ones
whose strength, date or evidence moved (stamping `derived_at`, which the stats
arm's fingerprint reads), and inserts the missing. It ends with one NOTICE:

```
[votes_full] merge: deleted 10728 / retyped 33482 / updated 63907 / inserted 0 / untouched 410005
```

That is the clone's first merge (cc-283): 31.4 s, against 73.7 s for a
delete-all + insert of the same 507,394 edges. A second call reads `… / 0 / 0 /
0 / 0 / untouched 507394` (15.9 s). The returned rows are each type's count in
the set, as before. On the clone, follow it with `VACUUM (ANALYZE)
public.entity_connections` (27.1 s; 108,117 dead tuples). On prod, never vacuum
by hand. The dispatched row `ec-vacuum-analyze` owns the table's vacuum after a
merge, on its 60 %-of-trigger line or its 24 h floor (prod's merge left 113,144
dead, about 21 % of the 540,314 trigger, so the floor fires it). Nothing
scheduled calls
`_votes_full()`. Every `ec-crawl` / `rebuild-ec-incremental*` command is
`'incremental'`, so it runs only by hand or through the incremental arm's
NULL-watermark fall-through.

**What the incremental arm retires (FIX-1422, cc-319).** The arm keys its
dirty set on a vote row's CURRENT (official, bill). Before FIX-1422 an edge
whose pair moved (a vote re-attributed to another official, or re-pointed to
another bill) or whose vote was deleted was never retired: only the merge
removed it. The clone held 1,076 such edges after 48 Senate officials' votes
were re-attributed to 48 others on 2026-08-01.

From `20261126006000` (on prod since 2026-11-26 20:07:11Z, cc-319; the first attempt at 19:47:11Z rolled back whole at its guard), two row triggers on `public.votes`
queue the OLD pair in `public.vote_edge_stale_pairs`:
`votes_capture_stale_pair_update` (`AFTER UPDATE OF official_id,
bill_proposal_id`, when the pair is distinct) and
`votes_capture_stale_pair_delete` (`AFTER DELETE`). Both call
`capture_vote_edge_stale_pair()`, one `INSERT … ON CONFLICT DO NOTHING` with no
handler. The arm's next cycle consumes the queue into its dirty set
(`DELETE … RETURNING`), deletes the pair's edge, and re-derives one from any
vote still on the pair. A cycle with only queued pairs leaves the watermark
where it was. The arm NOTICEs `[votes] FIX-1422: N captured pair(s) consumed
into the dirty set` when N > 0. Nothing is run by hand, and a `_votes_full()`
merge leaves the queue to the next incremental cycle.

Reading it. Rows between cycles are normal. A row older than the last vote
arm's cycle is not:

```bash
node scripts/db-query.mjs --prod "SELECT count(*), min(captured_at), max(captured_at) FROM public.vote_edge_stale_pairs"
node scripts/db-query.mjs --prod "SELECT n_tup_ins AS captured, n_tup_del AS consumed, n_live_tup FROM pg_stat_user_tables WHERE relname = 'vote_edge_stale_pairs'"
```

The second line's counters are cumulative since the last stats reset: captured
is rows queued, and consumed is rows the arm took.

The cost (cc-319, the clone): 5,000 votes moved in one statement over 2,761
pairs ran 559 ms with the triggers and 425 ms without (+31.5 %, about 27 µs a
fired row). The function opens no subtransaction.

Rollback: `scripts/fix1422-revert-vote-edge-stale-pairs.sql` drops the two
triggers by name (ACCESS EXCLUSIVE on `votes` for an instant, `lock_timeout`
5 s) and restores the `20261117000000` arm verbatim (`efb7d5f6…`). The table
and the function stay, inert. On prod, run it through the gate:
`--then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1422-revert-vote-edge-stale-pairs.sql"`.

**The FIX-1416 re-point on prod (cc-316, 2026-11-25).** Three writes, each one
transaction under its own claim. The re-point committed at 02:55:10Z: `28522
rows on 291 rolls moved, 0 rolls already on their PN, 15583 ms` (claim 17.8 s),
from 143 S-numbered `bill` stubs to their PN proposals. The merge,
`scripts/fix1416-prod-merge.sql` once (claim 02:56:25.818Z → 02:57:47.089Z,
81.3 s), printed exactly the re-point's part, with no drift since 11-18:

```
prod  [votes_full] merge: deleted 13767 / retyped 2 / updated 344 / inserted 13421 / untouched 505501
```

After it the stubs read 0 vote rows and 0 vote edges, and the PNs 28,918 rows
and 13,795 edges (374 + 13,421). Vote edges total 519,268. The retire committed
at 02:59:20Z: `retired 136, refused 0`, deleting 136 `proposals`, 136
`bill_details`, 136 `external_source_refs`, 168 `entity_tags`, 136
`entity_search_index` and 136 `enrichment_queue` rows. The seven short stubs
(`S 17`, `19`, `20`, `28`, `373`, `711`, `858`) stay, each with no votes left.
A dry run's rolled-back UPDATE leaves its dead tuples too: `votes` took 57,044
(the dry run's 28,522 and the apply's), 115 % of its 51,087 trigger
(`autovacuum_vacuum_scale_factor=0.05`), and autovacuum vacuumed it at
02:55:46Z.

**Readers a 0.250 edge meets** (cc-283 read 7; none filters on strength in SQL):

| reader | effect on an advance edge |
|---|---|
| `/api/graph/sunburst` | sized `strength × 1,000,000`, so half a final edge's wedge; sorted by strength before the top-10 cut |
| `/api/graph/snapshot` | `ORDER BY strength DESC` then `LIMIT` (default 100) |
| `get_group_connections` | `ORDER BY amount_cents DESC NULLS LAST, strength DESC LIMIT` |
| ForceGraph "Min strength" slider | default 0; at 0.3 and above it hides 0.250 edges |
| `/api/graph/connections` | hidden unless `include_procedural=true` (`strength` below 0.5, FIX-1433); when shown it carries `voteTier: "advance"` and reads `Voted Yes/No to advance` |

Rollback: `scripts/fix1409-revert-vote-edge-question-rule.sql` restores the two
old bodies verbatim and drops nothing. The next `_votes_full()` under them is
the old delete-all + insert.

### The scoped donor repair's evidence order (FIX-1211, FIX-1504, FIX-1525, cc-445)

`rebuild_ec_donation_edges_for_donors(uuid[])` (FIX-1211, `20261003020000`)
re-derives named donors' donation and opposition edges after an FR rewrite; it
runs on demand only, from `fr-rewrite-drain.ts` and `remediation-manifest.ts`.
Its two aggregations copy the crawl window's, and
`ec-donation-edges-for-donors.test.ts` holds the copy to each function's newest
definer under `supabase/migrations/` (FIX-1504; until cc-445 it read FIX-1069's
window, which FIX-1441 replaced). Until cc-451 the copy
differed in one thing, on both arms: since FIX-1441 (D5) the window orders
`evidence_ids` by `occurred_at DESC NULLS LAST, fr.id`, and the repair ordered by
`occurred_at` alone. `occurred_at` is a date, so on a tie the repair's array could
carry another order, and past a hundred rows other ids, than the crawl's; the
crawl's merge then read the edge as changed and rewrote it the next time its donor
was dirty. On the
clone the old body's arrays differed from the window's expression on all three
tie fixtures (three rows on each arm, and a 105-row pair). The catch-up is
FIX-1525, `20261222001000_fix1525_1_ec_donation_edges_for_donors_tie_break.sql`:
`20261003020000`'s body with `, fr.id` in its two `ORDER BY`s and nothing else, guarded on
`md5(prosrc)` `0b1f9fe9aea5e0eb35267d2e40191b44` → `1f93285596dd4a36b59236fdec20ff14`,
the grants restated, a read-back. Its revert,
`scripts/fix1525-revert-ec-donation-edges-tie-break.sql`, puts `20261003020000`'s
body back byte for byte.

**Pushed (cc-451), 2026-12-22 02:21:33Z**, one class-P push with FIX-1458's file
(§The crawl's pace). Prod's `md5(prosrc)` went `0b1f9fe9…` → `1f932855…`, with
`{search_path=public}`, SECURITY DEFINER and the ACL as they were.

- **The push rewrote no edge.** An edge the old body wrote with a tie keeps its
  order until the crawl next reads its donor dirty.
- **The revert's run line,** from the primary checkout:
  `node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1525-revert-ec-donation-edges-tie-break.sql`

### The FEC loader (FIX-1532, FIX-1533, FIX-1535, FIX-1536, FIX-1542)

`runFecBulkPipeline()` in `packages/data/src/pipelines/fec-bulk/`, in the
nightly's fec phase: every Saturday, any night with a resume pending, and any
night FEC's individual-contributions file is newer than ours. What a landing
costs: `docs/audits/2026-12-22-fec-landing-read.md`.

#### Which cycles the nightly loads (FIX-1532)

The lists follow the files, not the calendar. `nightlyFecCycles` (`drop-check.ts`)
owns both; the run's defaults, the drop trigger and the recorded probe read it.

| the run's date | the next cycle's four files | `indiv` | PAC and expenditures |
|---|---|---|---|
| 2026 | not asked about | 2026 | 2024, 2026 |
| 2027 | any one is a 404, or unreadable | 2026 | 2024, 2026 |
| 2027 | all four exist | 2026, 2028 | 2026, 2028 |
| 2028 | not asked about | 2028 | 2026, 2028 |

- **The four are `indiv28.zip`, `weball28.zip`, `cm28.zip` and `pas228.zip`**
  (FIX-1536): the drop trigger reads the first, and the loader skips the whole
  cycle without any of the others. Listed on `indiv` alone, 2028 would be
  skipped, stay pending, and run the loader every night.
- **The question is four HEADs at once, in an odd year only,** bounded at 30 s.
  The fec job and the enrichment-light job are two processes, so a night asks up
  to twice. Each prints one line, with `published`, `not published` or
  `unreadable`, naming the files that decided it. A 404 outranks an unreadable:
  `[fec-cycles] next cycle 2028: weball28.zip not published (HEAD 404) → cycles=2024,2026 indiv=2026 (FIX-1532, FIX-1536)`.
  An even year prints none.
- **What the run took:** the fec job's log prints `Cycles to process: 2024, 2026`
  and `Indiv cycles: 2026`. The claim says the same (`nightly fec_bulk drop run
  <id> cycles=2024,2026 indiv=2026`), but only the jobs it held off print it, in
  their `skip_reason`.
- **A drop is pending when any listed `indiv` cycle is ahead of its own
  watermark.** Each cycle has its own `[fec-drop-check]` line.
  `pipeline_state.fec_drop_probe` holds one: the first pending in list order,
  else the last listed. With two cycles listed, an unreadable HEAD on the other
  one is in the log only.
- **The override still wins:** `FEC_CYCLES`, `FEC_INDIV_CYCLES`, each on its own.
  Set, it never costs the HEAD. A resume narrows to its one pending cycle, and a
  hand run of `data:fec-bulk` keeps its own four-cycle default.
- **A listed cycle whose other files are not out yet does not fail the run.** A
  404 on `weball`, `cm` or `pas2` skips the whole cycle with a line; on `cn` the
  cycle goes on without new candidates; on `ccl` or `indiv` it skips the
  individual stage; on the expenditure file, that stage.
- **One thing a second `indiv` cycle still meets.** When both cycles stream in
  one run, only the first has the FIX-754 checkpoint: a kill during the second
  starts that one over, and its emit sets are never stamped complete, so the
  residue audit refuses that slice.

#### The kept aggregate (FIX-1533, first step)

Each drop's merged aggregate goes to R2 after the sort. The next landing compares
its own with it (below), and may then send only what changed.

- **Where:** bucket `civitics-cache`, `fec/<cycle>/aggregate/<stamp>/`, the stamp
  being the zip's FEC `Last-Modified` (`20261227T191823Z`). `agg.sorted.gz` has
  one record a donor, route and recipient; `meta.sorted.gz` one a donor; both
  hold the groups under $200 too. `manifest.json` goes last, so its presence
  means both files are whole: the zip's three headers, the stage's counts, the
  floor, the key layout and the record format with their versions, each file's
  bytes and sha256, and the GitHub run. From cc-471 it is version 2 and carries
  `writer_version`, `FEC_WRITER_VERSION` beside the three writers: bump it when a
  field they store changes.
- **The recipient maps** go beside it just before the committee stage, as
  `recipients.json.gz`: `{version, cycle, candidates, committees}`, FEC id to our
  id, as the two donation writers are handed them. 60 s at most. A landing that
  takes two nights keeps the last night's.
- **Best effort** (`keep-aggregate.ts`). It uploads beside the writers. The
  stage's cleanup waits for it, never past five minutes from its start. The log
  reads `aggregate kept at <key> — agg … MB, meta … MB`, or one warning,
  `aggregate NOT kept at <key>: <reason>`, and the run goes on.
- **On the sync row:** `metadata->'aggregate_kept'` is `{ok, cycles: {"2026":
  {ok, key, agg_bytes, meta_bytes}}}`, with a `reason` in place of the sizes when
  it failed. No key at all means no cycle was streamed whole.
- **Not kept:** a scoped run (its aggregate is a subset), a night the watermark
  skipped, a resume with every individual stage done, and any run whose database
  is local. The candidate route holds only the candidates that database knows,
  and `.env.local` carries the R2 credentials, so a hand run on the clone would
  otherwise overwrite prod's. A resumed night that streams again keeps again
  under the same key.
- **Size:** about 132 MB a drop, 7 GB a year of weekly drops (12-20's file run on
  a workstation: `agg` 58.9 MB, `meta` 73.5 MB). Nothing deletes old ones.
- **Sizing a difference:** put two drops' three files in two directories and run
  `node scripts/fec-aggregate-diff.mjs <older dir> <newer dir>` (`--json` for the
  rows). No database, about 20 s at full size. `ordinal only` is a donor whose
  one difference is the line it was first seen on in FEC's file: no writer sends
  it, and it moves for nearly every donor every week. The first line names the
  rule each side's dates were chosen by and, under `date`, the last day it took.

#### What a landing sends: every row, or what changed (FIX-1533)

**The switch is off, so every landing is whole.** Built and rehearsed in cc-488
(`docs/audits/2026-12-28-fec-changed-only-rehearsal.md`). Turning it on is
Craig's word, asked for after 2027-01-17's read.

A **changed-only** landing sends the donors that changed since the last landing.
On each donation route it also sends the donors with a record to a recipient whose
id of ours moved, is new or left. A donor's records on a route go whole or not at
all. The totals, the recipient committees, the under-$200 brackets and the keeper
still read the whole file.

The mode is decided once a landing, before its first writer, and kept in
`pipeline_state.fec_bulk_run_state` (`landing_mode`, `landing_mode_reason`,
`landing_base`). The log says it in one line, `[landing-mode] whole — the switch is
off`, and so do the receipts, first.

**A landing is whole when** any one of these holds, and the reason is printed:

| reason | what it means |
|---|---|
| `the switch is off` | no `{"on": true}` at `pipeline_state.fec_landing_changed_only`; malformed or unreadable is off |
| `FEC_LANDING_WHOLE is set` | the variable, read once a run: `1` is whole whatever the switch says. No workflow sets it |
| `a scoped run`, `the run was started by hand` | only the nightly's own run may be changed-only |
| `the run lists 2 cycles' individual files` | a donor's row has no cycle, and each landing writes its own name, place and job over the other's. **From the week FEC publishes the next cycle's files, every landing is whole** |
| `an older drop landed in part …` | a donor that changed in that drop and changed back in this one compares as unchanged. The drop is noted at `pipeline_state.fec_landing_part_landed`, and counts until a later landing finishes; nothing clears it |
| `its run state cannot be saved` | another landing's is pending, or FEC gave the file no `Last-Modified` |
| `no base to compare with: …` | the shadow's own reason: nothing kept, a local database, another format or floor, a hash that does not match, five minutes gone, `FEC_LANDING_SHADOW=off` |
| `the base's writer version is …` | what the writers store has changed (`FEC_WRITER_VERSION`) |
| `the base's recipient maps are missing …`, `the base kept no committee map` | moved ids could not be told |
| `the first drop of a month is whole` | by the two files' own `Last-Modified`, in UTC |
| `the base has no landed.json`, and any reason that starts with the base's landing | the base did not land clean (below) |
| `begun changed-only from …, and turned whole: …` | a second night that could not compare with the same base. Every individual stage starts again at row 0 |

**`landed.json`** lies beside each drop's aggregate, written by every landing once
the watermark is saved: the drop, the mode, the base, the nights it took, the rows
sent and refused by writer, which stages finished, every stage error the run went
on from, and whether a later night's records or ids differed from the first's
(`inputs_moved`). The sums live in the run state, so they cover a killed night. A
base is trusted only when every stage finished, nothing was refused, no error was
gone on from, every night was counted and `inputs_moved` is false. The expenditure
stage counts too: a night FEC's expenditure file cannot be read makes the next
landing whole. If the record is not written, that is one warning and the next
landing is whole.

**On and off,** from the primary's `packages/data`, behind the class-P gate each
file names:

- on: `scripts/fix1533-switch-on.sql`; off: `scripts/fix1533-switch-off.sql`. Both
  touch one row and no donation.
- **To go back, run the off file. The next landing is then whole,** which repairs
  whatever a changed-only one left. One under way keeps its mode, its second night
  too; `FEC_LANDING_WHOLE=1` turns that one whole.

**What a changed-only landing does not repair.** It sends nothing for a donor whose
gifts did not change, so a row somebody else changed or deleted stays so until the
next whole landing, the first drop of the next month at the latest. Before a large
one, or after a scoped run by hand, make the next landing whole. The list by script
is in the audit.

**What reads differently after one:**

- `metadata.landing_shadow`: `mode`, `mode_reason` and `sent` by writer; `missed`
  reads `not measured`. The INSERTs carry no `RETURNING`.
- `fec_emit_runs` gains no row for the two individual slices, and the residue audit
  and its remediation refuse them until a whole landing: `the newest complete run
  for this slice is not the last drop's`. They refuse beside an unfinished landing
  too. The PAC slices are as ever.
  **They do not yet refuse a whole landing that took two nights,** whose set holds
  only the last part (FIX-1586): with `nights` over 1 in `landed.json`, run neither.
- `fec_cycle_full_pass_at()` (FIX-957) keeps the last whole landing's time.
- `rows_inserted` on the sync row falls to what was sent, and the landing is shorter.
  **Under 30 minutes of nightly, the dispatcher does not take it for a landing**
  and sets no hold (`landing_after_minutes`).

#### The landing's shadow (FIX-1533)

Beside a whole landing, `landing-shadow.ts` counts what a landing that sent only
the changed donors would have left out. **Going live waits on two shadow Sundays
with 0 missed,** and on Craig.

1. **The base.** Before the first writer, the last landed drop's kept aggregate
   comes down from R2 (about 132 MB). The cycle's watermark names it, since that
   is written only when a landing finishes. It must have this run's key layout,
   record format and floor, and match its manifest's sha256.
2. **The merge** (`landing-merge.ts`, about 13 s on a workstation) gives the
   changed donors: a pair at $200 is new, gone or moved in cents, count or date,
   or one of the six donor fields moved on a donor with a pair at $200. A changed
   donor counts whole, because two FEC candidate ids can be one stored row.
3. **The count.** Each of the three writers' INSERTs gains a `RETURNING` of its
   arbiter columns. A row written for a donor not in the set is a **miss**:
   `recipient moved` when our id of its recipient changed since the base,
   `unexplained` otherwise.

- **Bounded.** Steps 1 and 2 share five minutes. Past it, or on any error, one
  warning says why, and the landing goes on with the statements it always had.
  With no base the statements are the same too.
- **A fault in the shadow's own code is one warning, never the landing's**
  (cc-473): `[landing-shadow] given up for this landing, which goes on as before:
  <where>: <reason>`, `<where>` being the call it happened in. The shadow is then
  off for the night. The sync row's report stops where it got to, with `base_ok`
  false; `shadow.json` and `gone.tsv.gz` are not kept.
- **Never** for a scoped run or a local database.
- **To switch it off:** `FEC_LANDING_SHADOW=off`, read once a run. Unset is on;
  any other word is on, with a warning. The recipient maps are still kept. No
  workflow sets it.
- **In R2, beside the drop's own aggregate:** `recipients.json.gz`;
  `gone.tsv.gz`, the pairs the file dropped or that fell under $200 (donor
  fingerprint, route, recipient's FEC id, the base's cents, count and date, and
  `absent` or `under floor`; no header line); and `shadow.json`, the report below
  with up to 200 misses a writer. **Nothing is deleted for a gone pair.**
- **In the log:** every line starts `[landing-shadow]`, one a fact. A night with
  no base prints one, `base: none — <reason>`.
- **On the sync row:** `metadata->'landing_shadow'->'cycles'->'2026'`. The
  receipts' section 5 prints it.

| field | what it says |
|---|---|
| `version` | the report's shape: 2 from cc-473, which added `failed` and `stage_error`; 3 from cc-488, which added the next two |
| `mode`, `mode_reason` | what the landing sent, and why; null when the stage stopped before that was decided |
| `sent` | rows sent this night by writer, with a base or without |
| `base`, `base_ok`, `reason` | the base's stamp or `none`; whether it was merged and the shadow ran to its end; why not |
| `resumed` | an earlier night landed part of this drop, so the counts are this night's alone |
| `latest_date`, `writer_version` | each side's date rule and bound, and writers' version. A difference moves many rows at once |
| `seconds` | `download`, `check`, `merge` |
| `changed_donors`, `changed_by_reason` | a donor counts once under each reason it has |
| `records`, `gone` | pairs at $200, by route: `C` a candidate, `M` a committee |
| `would_send` | records of changed donors, by writer. Two that are one stored row count twice here and once in `sent` |
| `recipients` | FEC ids `moved`, `new` and `left` in each map; `not computable` when the base kept no maps |
| `stages` | by writer: `sent`, `would_send`, `written`, `changed` (the server's own count of `written`), `missed` (`not measured` on a changed-only landing), `partial`, and `failed`, the rows of `sent` in batches the database refused. Null: did not run to its end this night, or no shadow was counting |
| `stage_error` | the error that stopped the individual stage, or null. The run goes on without the rest of the cycle and its sync row still ends `complete` |

**A landing with `failed` over 0 or a `stage_error` is not a base a changed-only
landing may trust.** The watermark moves past a failed batch, and the refused rows
are no miss. `landed.json` is what enforces it, over all the landing's nights. Where
this report does not say it:

- a landing that took two nights has a report on each night's row, and the second
  does not repeat the first's `failed`. Read both;
- with no base `stages` is null, and the row's `rows_failed` is every writer's sum;
- a stage that stops before the shadow starts, in the unzip or the sort, leaves no
  `landing_shadow` at all.

**Reading a miss.** Look the sample up in `shadow.json`. `recipient moved` is
expected when an official or a committee was merged. `unexplained` is a row that
someone else changed since the last landing, a recipient we could not resolve
last time and can now, a drop that landed in part before a newer one replaced
it, a changed writer (`writer_version`), or a fault in the rule.

#### The first kept drop (cc-515)

Sunday 2026-12-27's landing, `fec_bulk` 21:09:28Z → 23:08:43Z (7,154.2 s; the Sunday
before 7,123.2), is the first whose aggregate was kept.

**In R2,** under `fec/2026/aggregate/20261227T191020Z/`, 141.2 MB in five objects:

| object | bytes |
|---|---:|
| `agg.sorted.gz` | 62,590,280 |
| `meta.sorted.gz` | 77,912,835 |
| `recipients.json.gz` (20,100 candidate ids, 7,906 committee ids) | 692,314 |
| `manifest.json`, version 2, writers' version 1, dates by `text` | 1,746 |
| `shadow.json` | 748 |

The upload took 2.2 s beside the first writer. The sync row's `aggregate_kept` reads
`ok` true with the same two sizes, and its `landing_shadow` reads base `none`: nothing
was kept at 12-20's stamp. With no base the three writers' statements are the ones they
always sent.

**The stages,** seconds, by the fec job's log:

| stage | 12-20 | **12-27** | rows sent | rows written |
|---|---:|---:|---:|---:|
| donor-entities | 1,149.8 | **1,155.6** | 1,635,803 | 3,752 (0.23 %; 3.97 % on 12-20) |
| indiv-to-candidate | 2,542.2 | **2,195.2** | 1,361,829 | 10,972 (0.81 %; 7.56 %) |
| recipient-entities | 11.3 | **13.8** | 5,729 | not printed |
| indiv-to-committee | 2,338.3 | **2,281.7** | 1,276,094 | 20,825 (1.63 %; 5.26 %) |
| small-dollar brackets | 0.6 | **1.9** | 10,517 | not printed |
| small-dollar rollup | 371.6 | **361.1** | | |

**It can be 01-03's base for the shadow.** Every stage finished, no writer had a row
refused (`rows_failed` 0, and 0 in each writer's line), `stage_error` is null and no run
state is left. The manifest's key layout, record format and floor are today's.

**It could not be a changed-only landing's base.** It has no `landed.json`: the code that
writes one landed the day after. The switch is off, so nothing turns on this. The drop of
01-03 is the first that can leave one.

To read a landing's row whole: `scripts/fix1533-read-landing-row.sql`.

#### The latest-gift date's rule (FIX-1535)

A donation row is one giver, one recipient and one cycle, and its `occurred_at`
is the latest gift. **Today that date is often wrong.** FEC writes `MMDDYYYY` and
the loader keeps the largest as text, so December 2025 beats June 2026. On
12-20's file that is 638,605 of cycle 2026's rows, 23 %. Amounts are right.

- **The setting:** `FEC_LATEST_DATE_RULE`, read once a run. Unset or `text` is
  today's comparison; `date` compares year, month and day. Any other word is
  `text` with a warning. The run prints a line only under `date`.
- **It is off, and no workflow sets it.** It turns on for the drop of Sunday
  2027-01-10, by a later prompt. That rewrites every one of those rows and starts
  the work that follows a rewrite.
- **The bound:** under `date`, a gift dated after the file's own day is refused.
  The file's day is the UTC day of its FEC `Last-Modified`, the indiv file's for
  individual gifts and the pas2 file's for PAC gifts; where the HEAD failed it is
  the run's own day. A pair with no other date stores January 1 of the cycle
  year, as a pair with no date does. There is no lower bound.
- **A landing keeps the rule it began with.** `pipeline_state.fec_bulk_run_state`
  carries `latest_date_rule`, and a resumed night takes the rule from there; a
  state without the field is `text`. The log says so: `latest-gift date by the
  "text" rule, from the run state this landing began with; FEC_LATEST_DATE_RULE
  says "date", which waits for the next drop`.
- **What moves when:** PAC rows on the first `fec` phase after the setting, in
  every listed cycle, a pending resume or not (that arm has no cursor);
  individual rows at the next drop.
- **The kept aggregate says how it was made:** `latest_date_rule` and
  `latest_date_bound` in the manifest, the bound null under `text`.
- **Counts, readers and what a landing sets off:**
  `docs/audits/2026-12-24-fec-latest-date.md`. To count again:
  `pnpm --filter @civitics/data data:fec:latest-date`.

#### The emit keys: one run a slice (FIX-1542)

`fec_emit_keys` holds the key of every donation row a landing sent;
`fec_emit_runs` has one row a run, with its count. A slice is a cycle and a
source. The residue audit reads a slice's newest run and no other, so older keys
are weight: 29.3 million keys and 8.36 GB on prod by 2026-12-30, when the three
files below cut it to 2.9 million and 0.73 GB (cc-489).

**Kept:** the keys of each slice's newest complete run. **The ledger keeps every
row,** the only record of each week's counts. An old run then has a count and no
keys, and the audit refuses it (`emit-set key count disagrees with the ledger`).

**After each landing the loader prunes** (`pruneAfterLanding`, `emit-set.ts`): once
the run state is cleared and the sync row written, it deletes the older complete
runs' keys of every slice that process stamped.

- **More than 3,000,000 keys in a slice's older runs is a backlog, and it deletes
  nothing:** `! emit keys not pruned — cycle 2026 fec_bulk_indiv: 9 older runs still
  hold 10,742,785 keys, over 3,000,000; nothing deleted`. The three files below clear
  it. The count is the ledger's, of the runs that still hold keys (ruling 31a).
- **A fault is one warning,** `emit keys not pruned: <reason>`, and the landing
  stays complete. Each statement has 5 minutes.
- **Only a landing prunes.** Saturday's run stamps the two PAC slices and leaves
  them, so an ordinary Sunday finds two older PAC runs and deletes both. A PAC run
  is about 130,000 keys, so a landing that needed a second night, or some weeks with
  no drop, still ends in a prune: over 20 leftover runs reach the limit. An
  individual run is about 1.4 million: two older ones go, three are refused.
- **What it costs, full size on the clone:** 9.9 s for a Sunday's 2,896,517 keys,
  1.3 GB read, 0.5 GB dirtied, no WAL (the table is UNLOGGED). No dispatched
  VACUUM row owns the table; autovacuum came for it 20 s later by itself and took
  192 s. The next week's keys reuse the space, so the table stays near 1.5 GB.

**Clearing a backlog,** by hand, in this order, each through
`node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout <bound> --file scripts/<file>`:

| | file | what it does | on the clone, 26.1 M rows | on prod, 29.3 M rows, 2026-12-30 | bound | undone by |
|---|---|---|---|---|---|---|
| 1 | `fix1542-build-kept.sql` | copies the kept runs into `fec_emit_keys_kept`, builds its index, counts every slice against the ledger | 30–46 s; 1.8 GB read, 1.0 GB written | 67 s: copy 42.6, index 19.6, analyze 1.9, count 2.3; 1.5 GB read | `10min` | dropping the copy (its header has the line) |
| 2 | `fix1542-swap.sql` | renames the live table to `fec_emit_keys_old` and the copy to `fec_emit_keys` | locked 10–34 ms, after up to 1 s for an autovacuum to give way | locked 23.6 ms | `60s` | `fix1542-revert-swap.sql` |
| 3 | `fix1542-drop-old.sql` | counts the live table again, drops the old one | 1.6 s; 7.1 GB back | 2.0 s; 8.36 GB back | `10min` | nothing |

- **Prod can be slower than that.** Its disk gives about 25 MB/s in a burst and 11 at
  its baseline: allow 2 to 5 minutes for file 1 on a busy evening.
- **Read the new table back with one grouped count** (`GROUP BY run_id, cycle_year,
  source`, 3 s). A count a slice, sent straight after the swap, ran past 2 minutes.
- **Files 1, 2 and the revert refuse** while `fec_bulk_run_state` is present, the
  loader's lock is held, a nightly phase is running, or another backend is writing
  either table. File 1 also refuses if any slice's newest run is not complete.
- **File 2 refuses if the ledger has moved since file 1:** run file 1 again, which
  replaces its own copy.
- **The revert refuses once a landing has written to the new table,** since going
  back would lose that run's keys. File 3 does not mind a landing in between.
- **Each file is one transaction:** a refusal leaves nothing behind.

### The USASpending loader (FIX-1298)

`packages/data/src/pipelines/usaspending-bulk/`. It reads USASpending's archives
and stores one row an award, at the award's total to date. A run plans its files,
folds each archive to one line an award on disk, asks USASpending for the largest
contracts those files cannot check, and for those booked under two numbers, writes
the lines in parts of 250,000 awards, and then checks itself. Every fact below is on the run's
`data_sync_log` row (`usaspending_bulk`, `usaspending_bulk_assistance`).

| what you want | command, from `packages/data` |
|---|---|
| the monthly delta | `pnpm run data:usaspending-bulk:prod -- --category contracts --max-minutes 240` |
| catch up after a gap | add `--force`: the newest Full, then the delta |
| one older year, awards we hold only | `--fy 2025 --only-stored` |
| go on after a kill or a dial stop | the same command again |
| a whole load by hand on prod | the same command with `--max-minutes 55`, again and again: *In sittings*, below |
| take a load back | `node ../../scripts/usaspending-undo.mjs`, below |

A resumed run says `Going on from line N`. The archive and its fold stay in the
work folder until the category completes, about 4.5 GB for all four December files:
`usaspending-bulk/` in the temp folder, or the one `--work-dir` names. A run that names other files starts over; the log says
`Discarded …`.

**A listing that was refused.** `status = failed`, and `error_message` starts with
`USASpending's file listing`. It quotes the answer: an HTTP status that is not
200, a body that is not JSON, or a list with no file of the category. Nothing was
read or written, and the baseline did not move. Try the request by hand:

```bash
curl -s -X POST -H 'Content-Type: application/json' -d '{"agency":"all","fiscal_year":2026,"type":"contracts"}' https://api.usaspending.gov/api/v2/bulk_download/list_monthly_files/
```

`complete` with nothing loaded now means one thing: the list was read, it names a
delta, and we have that delta.

**A gap.** `error_message` starts with `Refused: N days lie between`. USASpending
lists only the newest delta, and does not say when it starts, so more than 45 days
after our baseline a delta may have come and gone. `metadata.chain` has the dates.
- `--force` is the answer: the Full holds everything for its fiscal year. What
  stays missing is a change to an award of another year that fell between the two
  deltas. An older year's Full (`--fy N --only-stored`) mends that year.
- `--accept-gap` reads the delta alone. `metadata.chain.accepted` then says so.

**The largest contracts no file can check** (cc-499). An office's running total can
be double, and only an award's whole history shows it. So before a contracts run
writes, the 1,000 largest awards its files leave unchecked are read from
USASpending's award record, one a second at most (1.4 s each on 12-26). Those rows read
`amount_basis = award_record`. `--records N` sets the number, 0 turns it off.
`metadata.records` has what was asked, both sums, and the largest differences.
- **Beside them, a contract booked under two transaction numbers or more** (cc-503).
  It prints one number's total, so it ranks far too low to be among the largest: one
  prints $125M and is worth $3,093M. Up to 600 of those are read too, the largest
  first. The December files show 359, $7.0B as printed and $20.5B by the record.
  `metadata.records.split` counts them apart. `--records 0` turns off both.
- **A record under a tenth of the files' figure is refused** (cc-503), zero and below
  included. USASpending adds up the transactions it holds, and for some awards it
  holds few: little from before late 1999, and for two NASA ordering vehicles nothing
  older than 2026-11-09. The running total stands, unchecked; a stored row is left. The
  log names each, and so does `metadata.records.refused`, with both figures. Of 899
  records read in December four were under 7 % and all four were short; the next four,
  at 20 to 37 %, look right.
- An award that is not answered keeps the running total, as before. After 20 in a
  row without an answer the run stops asking and loads.
- Only a new reading replaces such a row. A later file that names one has it read
  again first, beside the 1,000; not answered, the row is left
  (`awards.left_record`). The list is `pipeline_state.usaspending_award_records`.
- The answers are in the work folder beside the folds, so a resumed run does not ask
  again. The witness never draws these awards: it would compare a figure with itself,
  or with a record that was refused.

**In sittings** (cc-503). A load by hand on prod is not one run. It is the same
command with `--max-minutes 55`, again and again, until it says `complete`:

0. **The folds, where they are kept** (FIX-1598). Start every sitting with
   `--work-dir C:/Users/Craig/civitics-undo/folds --require-folds`. The loader reads its
   folds in that folder and keeps its record file there. Nothing is copied into the temp
   folder: on 2026-12-30 Craig's `TempSweep` task, which deletes what is older than 3 days
   in `%TEMP%`, took both contracts folds out of it just before sitting 1 (cc-516).
   - **Before its claim** the sitting reads USASpending's list and looks for the fold of
     each file it plans. All there: `Folds: 2 of 2 planned files`, and it goes on.
   - **Exit 3: a fold is missing.** One line a file, `No fold for <file> (<MB> MB) in
     <folder>`, then `Refused before the claim: --require-folds`. Nothing was claimed,
     written or downloaded. Either the fold is gone, or USASpending lists another file now:
     a fold counts for one file at one size. Without `--require-folds` the same sitting
     downloads the archive and folds it, under its claim. The check comes after step 1's
     hold, so list the folder before that.
   - **Exit 1 with `The folds could not be checked`:** USASpending's list did not answer,
     or the plan is refused (*A gap*, above). Nothing was claimed or written there either.
   - **A finished contracts run removes its own files** from that folder: both folds with
     their `.reduced.json`, the record file, and a zip of the same name if one lies there.
     Everything else in it stays, and so does `~/civitics-undo/archives/`, where the zips are.
     The same line once more then ends with 3, and that is right: there is nothing to load.
   - **The record file names its database.** One that a clone run left there is not taken by
     a prod sitting; it is renamed `contracts.records.jsonl.aside-<time>`, and the log says so.
   - A run without the two flags works in the temp folder as before: copy each fold and its
     `.reduced.json` into `usaspending-bulk/` there the same day, and list it right before sitting 1.
1. **The hold first.** `scripts/usaspending-load-hold.sql`, on a copy, with its instant
   at the start + 6 h. The dispatcher holds itself after the nightly's landing and for
   nothing else, and each sitting lets its claim go at its end. Without a hold the
   crawl arms start on the new rows between two sittings.
2. **A sitting.** It goes on from its line, appends to the same undo file and asks
   USASpending for nothing twice. Its start costs 7 to 32 s, nearly all of it
   USASpending's file list; the first sitting reads the folds for 48 s more, and the one
   that reaches the delta 16 s.
3. **The front door, between two sittings:**
   `pnpm --filter @civitics/data data:census:cancellations:prod`. Exit 0, and the next
   sitting starts. A FAIL stops the load by not starting it: wait, read again, and
   stop for the evening if it stays. Nothing has to be killed. In October it took a
   kill, which left seventeen holds and a stale label behind.
4. **The old rows,** the same evening: *The old API loader's rows*, below.
5. **The hold again,** its instant at now + 3 times the minutes the sittings loaded, 12 h
   at most. In October both loads cost the site pages, mostly after the loader had let
   go. Under the hold the 06:00Z refreshes come late, up to about 16:00Z; the canary
   reports them at 36 hours, so it says nothing.

What starts by itself between 23:15Z and 06:00Z on a weekday and does not defer: the
probes, the watchdogs, the dispatcher's tick, two retentions (01:51Z, 04:15Z),
`platform-counts-daily` (03:53Z, 5 s) and the canary (05:00Z). None writes these tables.
The table's vacuum is a dispatched row that defers since 2026-10-17, so the evening is
open until about 05:00Z.

**Taking a load back** (cc-499). A standalone run keeps the stored row of every award
it changes, and the key of every award it adds, in a file on the machine it runs on:
`~/civitics-undo/usaspending/<host>.<category>.<run's start>.undo.gz`, with an `.idx`
beside it. Keep the two together. The path is printed as `Undo file:` and is
`metadata.undo.file` on the run's row. A resumed run appends to the same file. A run
does not start with under 3 GB free there, and stops before a batch it cannot keep.

```bash
# dry, from the PRIMARY's packages/data: it counts and writes nothing
node ../../scripts/usaspending-undo.mjs --prod --yes-i-mean-prod <file.undo.gz>
# for real, under a claim
pnpm run session:wait-for-gate:prod --expected-minutes 120 --census stop --reason "take the USASpending load back" \
  --then "node ../../scripts/usaspending-undo.mjs --prod --yes-i-mean-prod --apply <file.undo.gz>"
```

- For several runs of a category name all their files, in any order: the oldest
  version of a row comes back. Contracts and grants are two calls.
- A row that something else changed since the load is left, and its key is in
  `<file>.left.txt`. Stopped half way, the same command goes on.
- It does not move the loader's place: the next load of the category needs `--force`.
  Recipients the load created stay, with no award.
- The edges and the money rollups follow at their own refresh.
- A GitHub runner keeps no undo file.

**The witness.** `metadata.witness`: `read` awards were compared with USASpending's
own record, `equal`, `within_1_pct` and `off` (by over 5 %) count them, and `misses`
lists the ones that are off, in dollars. `status = partial` with
`stop_reason = witness` means over 5 % of them were off. Every line WAS loaded and
the baseline moved; a re-run would find nothing to do. Look at `misses`:
- ours about twice theirs: an office's doubled running total, on an award whose
  history the file does not hold. `metadata.awards.unchecked` counts those awards;
- ours far below theirs on a Defense award: an action published since the file was
  made. Defense's actions come out 90 days late;
- many small ones, all wrong the same way: a column changed its meaning. Stop.
- an older year (`--fy N --only-stored`) can end `partial` on one or two of the first
  two kinds, as cc-499's rehearsal of FY2025 did. The next step can start.

`unread` awards were not answered. A run whose `read` is 0 is unconfirmed, and the
log says so.

**The deleted list.** `metadata.deleted_awards.stored` holds the awards we store
that USASpending's deletion rows name and no file of the run shows live. The loader
never deletes them. A deletion row names one transaction, so an award on the list
can still be alive through a transaction the files did not carry. For each key,
open `https://www.usaspending.gov/award/<key>/`; only one that is gone there is
deleted, by hand, with Craig's yes on the exact statement.

```sql
SELECT d->>'key' AS award, d->>'dollars' AS dollars
  FROM data_sync_log l, jsonb_array_elements(l.metadata->'deleted_awards'->'stored') d
 WHERE l.id = '<the run>';
```

**How far the repair has got.** A grant row with no `amount_basis` still holds one
payment. A contract row with none is one of two things: not reached, or an award of
one payment that was right already, which the loader leaves alone
(`awards.right_unlabelled` on each run's row counts them; cc-499). So for contracts
this counts what was rewritten, and what is left can only be read against a file. It
reads every contract and grant row, so give it a limit:

```sql
SELECT relationship_type, count(*) AS n, count(*) FILTER (WHERE metadata ? 'amount_basis') AS repaired
  FROM financial_relationships WHERE relationship_type IN ('contract', 'grant') GROUP BY 1;
```

**The old API loader's rows.** A contract row keyed by a bare contract number
(`HT940216C0001`, no `CONT_` in front) is from the loader retired in May 2026. This
one never touches it. It holds a total from April, so once the properly keyed row of
the same award holds its total too, the award counts twice. They go by rule (cc-503),
**the same evening as the load**, for whatever it has reached by then:
`contract-flow-rollups-refresh` is due Thursdays at 14:00Z and would put both on the
graph's Spending view for a week.

| old row | what happens |
|---|---|
| one keyed row of the number and the same company, reached, within 25 % | goes |
| the same, further apart | goes when the keyed row is within 5 % of USASpending's record |
| one keyed row of the number, another company, reached, between half and double | the same; a pair Craig has not seen is printed first and waits for his yes |
| everything else | stays, and is printed with its reason |

```bash
# once, before the load: do the index ranges find every row on this database? `ok` has to be true
node scripts/db-query.mjs --prod --raw --file scripts/fix1298-old-rows-prove.sql
# after it, from the PRIMARY; the check opens no database and asks USASpending for about 90 records
node scripts/db-query.mjs --prod --raw --file scripts/fix1298-old-rows-read.sql > old-rows.txt
node scripts/fix1298-old-rows-check.mjs old-rows.txt --out old-rows-delete.sql
```

- The check writes the filled copy of `scripts/fix1298-old-rows-delete.sql`; the gated
  command is in its header. The delete checks the rule again and refuses when the rows
  have moved since the read.
- **More than one evening:** the three commands again after the next one, with another
  `--out`. The delete adds to its copy, `public.fix1298_old_rows`, and refuses an id
  that is in it.
- `scripts/fix1298-old-rows-revert.sql` puts every pass back at once. Drop the copy by
  hand when the pages have been looked at.
- The `contract_award` edges keep a deleted row's id and amount until the ec-crawl
  unit's contracts arm builds them again, which it does once the rows have moved; only
  the functions that build edges read those ids. The money rollups follow at
  `contract-flow-rollups-refresh`.

The order of the first load on prod, with hours:
`docs/audits/2026-12-26-federal-spending.md` §The first load on prod.

### The EDGAR daily 13D/G scan (FIX-1394, FIX-1410)

`edgar_daily` (`runEdgarDailyPipeline()` in `packages/data/src/pipelines/edgar/`,
in the nightly's fec phase) reads one SEC daily index file for
beneficial-ownership filings on the ~500 tracked S&P CIKs.

- **The directory.** Daily files are
  `https://www.sec.gov/Archives/edgar/daily-index/{YYYY}/QTR{N}/master.YYYYMMDD.idx`.
  `full-index/` holds only the quarter's cumulative files; a dated name under it
  does not exist.
- **A missing file answers 403, never 404.** The body is
  `<Error><Code>AccessDenied</Code>…`, the same as a real refusal. Status alone
  cannot tell them apart, so the run reads the quarter's listing first
  (`…/QTR{N}/index.json`). A file the listing does not name is
  `skipped / index_not_published`. `failed` means the listing failed, or a file
  it names answered non-OK. The error message carries the status, the URL and
  the body's first 120 characters. A file that was read with no tracked row is
  the quiet day: `complete` with 0 rows and `no_filings: true` (FIX-1516 E1,
  cc-440; until then `skipped / no_filings`, which the canary's clock never
  counted), with `index_file` and the 13D/G counts in metadata.
  A refusal does not turn the fec-phase red (the opm-fte pattern).
- **Which file.** The newest `master.*.idx` the listing names. The nightly
  starts at 21:00Z (16:00 ET), and a day's file is listed around 22:00 ET, so
  this is the previous business day's file. A weekend re-reads Friday's. In a
  quarter's first 7 days the previous quarter is listed too.
  `EDGAR_DAILY_DATE=YYYY-MM-DD` reads exactly that day's file instead. There is
  no watermark and no catch-up.
- **Form names.** `SCHEDULE 13D`, `SCHEDULE 13D/A`, `SCHEDULE 13G` and
  `SCHEDULE 13G/A`, plus the older `SC 13D/G` names.
  `metadata.rows_13dg_by_form` counts every 13D/13G-looking name, so a third
  renaming shows up there.
- **Dry mode: `EDGAR_DAILY_WRITES = false`** (`edgar/index.ts`). The run does
  everything up to the writes. It fetches at most 200 tracked filings, parses
  their cover pages and stops: no `shareholders` row, no edge, no review-queue
  row, no `pipeline_state` key. It logs `complete` with `metadata.dry_run: true`,
  `index_file`, `rows_13dg`, `rows_tracked`, `filings_fetched`, `not_fetched`,
  `documents_found`, `fetch_errors`, `holders_parsed`, `holders_with_pct`,
  `unparsed` and up to 5 `samples`. To switch the writes on, flip the constant
  in a commit (its test pins it false on purpose). cc-278's local read of
  `master.20261113.idx` parsed 0 holders from 95 filings. A tracked CIK is also
  often the filer rather than the subject (Morgan Stanley: 47 of 95 rows). Read
  those before flipping it.

```bash
node scripts/db-query.mjs --prod "SELECT started_at, status, error_message, metadata - 'peak_rss_mb' AS meta FROM data_sync_log WHERE pipeline = 'edgar_daily' ORDER BY started_at DESC LIMIT 5"
```

### IRS 990 archives and `partial` (FIX-1400)

`irs990.yml` (Tue 15:00Z) downloads each year's TEOS ZIPs and streams them
through `unzipper`, which inflates with Node's zlib — Deflate (ZIP method 8)
only. Some archives are Deflate64 (method 9: `2025_TEOS_XML_05A.zip` and
`_11B.zip`). zlib fails those with `invalid distance too far back` or
`too many length or distance symbols`. For those two messages only, the run
lists the archive with the runner's Info-ZIP `unzip` and extracts just the
needed `{OBJECT_ID}_public.xml` entries. That needs the binary: the workflow
step `unzip Deflate64 support (FIX-1400)` prints the build's `USE_DEFLATE64`
line. Without the binary, the original error stands.

The run ends **`partial`** when a download or extract failure leaves needed
object ids unresolved. `metadata.zips_failed` lists `[{zip, error}]` and
`metadata.object_ids_unresolved` lists the ids. A downloads page that lists no
archive counts as a download failure. `metadata.zips_via_unzip` names the
archives the fallback read. A clean run is `complete` with no new key. The
year's watermark stays withheld while ids remain, so the next Tuesday retries
them.

### What is stored of a nonprofit's officer (FIX-1469, cc-546)

`irs990_officers` holds one row an officer, a filing and a title: the name as
the filing prints it, the title, the hours a week and the pay. **An officer is
tied to no official.** The three match columns (`matched_entity_type`,
`matched_entity_id`, `match_confidence`) land NULL, and a run reads nothing of
`officials`. Nothing in a 990 says which person of a name the officer is.

Until `fbce966a` (cc-546, 2027-01-02) the import tied an officer to the one
`officials` row of the name, at confidence 1.0. Prod still holds those ties:

| the official's `metadata.source`, prod, 2027-01-02 | officer rows | officials |
|---|---|---|
| `fec_bulk_cn`, `fec_bulk_ie`: candidates | 30 | 15 |
| `plum_book` | 11 | 9 |
| none | 17 | 7 |
| all | 58 | 31 |

Nothing prints them. On prod the one routine or view that names the table is
`promote_candidate_to_elected`, which moves a tie to the promoted row.

**The held file** is `supabase/held/fix1469_officers_tied_by_name.sql`. It sets
the three columns to NULL on every row tied to an official, and keeps what they
held on the row, in `metadata.name_tie_removed` (`official_id`, `confidence`). It
stops over 200 tied rows. A tie to a `financial_entity` and `irs990_grants_out`
are not its concern. It is class P and waits for a supervised push.

**The line a push prompt needs:** `git mv` the file to
`supabase/migrations/<version>_fix1469_officers_tied_by_name.sql` and its revert to
`scripts/`; no pin moves with them and no test. Read this before and after, and
expect `58 | 0`, then `0 | 58`:

```sql
SELECT count(*) FILTER (WHERE matched_entity_type = 'official') AS tied,
       count(*) FILTER (WHERE metadata ? 'name_tie_removed')    AS kept FROM irs990_officers;
```

**The way back** is `fix1469_officers_tied_by_name_revert.sql`, through the gate. It
ties again the rows that hold the key, and takes the key off. It does not make the
import tie anyone.

**The day a page wants an officer beside an official,** the tie comes from a
reviewed list of pairs, as `person-links-reviewed.tsv` makes it for people, never
from the name. The table's comment in the database still describes the old rule.

### The executive seed's one row per seed id (FIX-1428, FIX-1429)

The nightly's `executive seed: inserted=… updated=… duplicates=… failed=…` line should read `inserted=0 updated=2 duplicates=0 failed=0`.
`officials_official_seed_id_key` (unique on `source_ids->>'official_seed_id'`) refuses a second President or Vice President row with 23505, and the seed counts that refused insert as `failed`. A lookup error also counts as `failed` and writes nothing.
So `failed` > 0 means a seed id was looked up and missed, or the lookup errored. Read the `executive seed:` error lines; `duplicates` > 0 cannot recur while the index exists.

### Who heads an agency (agency-leadership) (FIX-1491, FIX-1527, FIX-1529, FIX-1531, FIX-1537, FIX-1541, FIX-1544, FIX-1546, FIX-1543, FIX-1545, FIX-1548, FIX-1549, FIX-1469, FIX-1534, cc-459, cc-461, cc-464, cc-466, cc-469, cc-470, cc-475, cc-474, cc-476, cc-479, cc-490, cc-500, cc-502)

`pipelines/agency-leadership/` runs in the nightly's weekly block, and by hand
as `pnpm --filter @civitics/data data:agency-leadership`. `rule.ts` is the rule,
`plan.ts` decides what to write, `wikidata.ts` asks, `index.ts` runs both passes.

**The rule** (`headOf`). One person an agency, or nobody. The newest-starting
chairperson statement (P488) that Wikidata has not deprecated is current only
when all hold:

- it has a start, and no end or an end after today;
- it names a human with a name: the English label, else the `mul` one;
- the agency names an office (P2388), and the person holds a statement for that
  office (P39), not deprecated, with no end or an end after today;
- the store holds no confirmation of another person to the head's title after
  the start. The head's title is the office's English name without a leading
  "United States ". A pair that shares only a last name is not decided, so it
  overrules nobody.

**What a person's row takes.** `is_active` is the rule's verdict. `role_title`,
`term_start` and `term_end` come from the person's office statement ("Secretary
of the Interior"); without one, `Head of <acronym>` and the agency statement's
dates. A current head's start is the earlier of the office statement's and the
agency statement's, on the row (`term_start`) and on the edge: Hegseth's read
2025-09-05 and 2025-01-25. A head cannot be found by `role_title LIKE 'Head of %'`: read
`metadata.is_head` on the appointment edge.

**A former head the agency's page no longer names** (FIX-1546, cc-470): the
statement was removed or deprecated. The row goes inactive, and takes
`role_title`, `term_start` and `term_end` from that person's own statement for the
agency's office when that statement has ended and is not deprecated. The edge takes
the same title and dates and loses `end_known: false`; its `why` in the plan is
"Wikidata no longer states it; end: office statement". Penny Pritzker read "Head of
DOC" with no dates and reads "Secretary of Commerce", 2013-06-26 to 2017-01-20.

- With no such statement, or while one of theirs for that office is still in force,
  the row keeps the title and dates it had and the edge's end is unknown.
- A person another agency's page names this run is that agency's: neither the row
  nor the old edge takes anything here.
- A row that reads `Head of <acronym>` is one with no office statement. On 12-25 the
  clone held nine: Julie Su (DOL), Burrows, Berrien, Dhillon and Yang (EEOC),
  Gruenberg (FDIC), Jackson (NRC), Gensler and White (SEC). Wikidata names no office
  for the NRC; for the other four it does, and none of the eight has a statement for it.

**The end of a Wikidata edge** is the first of these that is known:

| the end | `metadata` |
|---|---|
| the office statement's | `end_date` |
| the agency statement's | `end_date` |
| the start of the office's next holder (office page, then agency page) | `end_date`, `end_inferred: true` |
| unknown | `end_date: null`, `end_known: false` |

`metadata.end_date` is never the run's day. With an unknown end the column
`ended_at` keeps the value it has, or takes the run's day once: read it as "not
open", never as a date someone left.

**What each pass may end** (playbook E17).

- The Wikidata pass ends `wikidata` edges with `position_property` `P488`, and
  nothing else. Its sweep, `closeStaleConnections`, takes the open ones whose
  statement is gone or deprecated.
- The nominations pass ends a `congress_nominations` edge in two cases: another
  person was confirmed to the head's title at that agency on a later day, or the
  PLUM Book records the end of the post they were confirmed to (below). When both
  hold, the edge ends on the earlier day. Any other confirmed nominee's edge
  stays open.
- When the Congress.gov paging stops early, that pass ends nobody by a later
  confirmation, and `metadata.congress_nominations` says `complete: false` and
  why. PLUM's ends are still taken: they are not read from Congress.gov. An agency
  Wikidata did not answer for is not written: `metadata.agencies_failed`.
- The table keeps one edge an official and agency, whatever its source. The
  Wikidata pass takes another source's edge only to open it for the current
  head, and never a confirmation's (`metadata.held_by_other_source`).

- It never writes a `wikidata` edge. A confirmation whose pair already has one
  is named in `metadata.held_by_wikidata`.

**PLUM's record beside a confirmation** (FIX-1541, cc-469; FIX-1543, cc-475). The
table keeps one edge a pair, and where the Senate confirmed someone it is the
confirmation. PLUM's record is kept in that edge's `metadata.plum_book`, by this pass
when it takes PLUM's edge and by the PLUM Book import when the confirmation is there
first: `position_title`, `start_date`, `end_date`,
`is_current`, `source_date`, `appointment_type`, `plum_person_id`,
`plum_position_id`, and `ended_at`, the column. Each run carries it. A pair PLUM
never had gets none.

PLUM's end ends the confirmation when its occupancy began on or after the
confirmation day and ended after it. The edge then reads `ended_at` and
`metadata.end_date` that day, `is_current` false and `end_source`
`"plum_book"`. An edge a later confirmation ended has no `end_source`. The rule is
on the days, not the titles: PLUM writes "COMMISSIONER" where the Senate writes "a
Member of the Nuclear Regulatory Commission …". These are not ends, and the
confirmation stays open:

| `why` in `plum_ends_not_taken` | what PLUM has |
|---|---|
| `no_end_day` | it reads the person as gone with no day: its import's sweep closed the edge, and the column is the import's day |
| `began_before_confirmation` | an earlier post, most often Senior Advisor |
| `no_start` | an end, and no day the occupancy began |
| `not_after_confirmation` | an end on the confirmation day |
| `not_reached` | a day still to come: PLUM carries the scheduled end of some terms while they are served. It is taken by the first run on or after that day |

The plan file lists both in full, `ended_by_plum` and `plum_ends_not_taken`. The log
row has the first as lines and the second as a count a reason. Both name everyone
the run read so, not only what it changed.

**Which confirmations are read.** The run asks `/v3/nomination/<congress>` for
the Congress sitting on its own day (`congressOn`) and pages to the end. For a
Congress's first 60 days it reads the one before it too, so the last
confirmations are not missed. If either list stops early, the paging is
incomplete.

- A nomination's id is `<congress>-<number>-<part>` from the item's own fields,
  because each Congress starts its numbers again: `119-11-13` and `120-11-13`
  are two people. An item that names another Congress, or none, is not written.
- `metadata.congress_nominations` says what was read: `congresses`, `listed`
  (Congress.gov's own count), `scanned`, and `left_out` by filter. `unparsed`
  there should read 0: a description with no name the parser can take is lost.
- Privileged nominees, chief financial officers among them, are stored like any
  other. The Senate's privileged calendar is a procedure, not a kind of office.
  The list never carries `isPrivileged`; only a nomination's own record does.
  A log row from before cc-464 has `left_out.privileged`, always 0.
- `left_out.repeated` counts nominations the paging gave twice. The list has no
  fixed order inside one update time, so a page edge there repeats one and skips
  another: as many were skipped. On 12-24 it read 3, and the 3 skipped were
  military.
- A title is kept without the full stop or the comma at its end. A term cut off a
  title used to leave its comma ("…, Department of Labor, for a term of …").

**Which agency a nomination is at.** The item's `organization` is compared with
each agency's name and short name, letters and digits only, any case, and with a
leading "U.S." or "United States" left off both sides: Congress.gov writes
"Department of Agriculture", our row "U.S. Department of Agriculture". An acronym
is compared as it is. Only the agencies the pass reads are candidates: federal,
with a `wikidata_id`.

- **The alias list** (FIX-1544, cc-470): `ORGANIZATION_ALIASES` in `index.ts` maps a
  name as Congress.gov writes it to our agency's acronym. It is asked only when the
  comparison above finds nothing. It has one entry, "Bureau of Consumer Financial
  Protection" → `CFPB`. `aliases_used` in the plan file, and in the log row's
  `metadata.congress_nominations`, names each alias used with its agency and its
  confirmations, and the run prints a line for it. Add one only for a name a
  confirmation has been read under.
- An organization that fits two agencies goes to neither, and is counted in
  `left_out.ambiguous_agency`. It read 0 on 12-24.
- An organization that fits none is counted in `left_out.not_our_agency`. Nothing
  is guessed. `unmatched_organizations` in the log row is how many distinct ones
  there were, of either kind; the plan file's `unmatched_organizations` lists
  each with its confirmed civilian nominations, and in `could_be` the agencies an
  ambiguous one fits. On 12-24 it read 38, with 203 confirmations, 100 of them
  the Judiciary's; with the CFPB's alias, 37 and 202. An agency of ours whose name
  Congress.gov writes another way shows up there.

**Whose row a confirmed nominee takes.** A name alone is not a person.

1. The row that carries the nomination's id, whatever its source.
2. Else a row of that name that already holds an appointment edge to that
   agency, open or ended: one of this pass's own first, then a PLUM Book row,
   then any other, the oldest within a kind.
3. Else a new row.

A Wikidata head's row (`wikidata_agency_leadership`) is never taken: it and its
edge are the Wikidata pass's. So one head can stand on two rows, a Wikidata one
and a confirmed one. A person confirmed at a second agency also gets a second
row, unless a row of theirs is already appointed there. Nothing merges them
(FIX-1440). A row taken gets the nomination's id and nothing else.

**Whether a nominee's row is active** (cc-469). It is active while it holds an open
appointment at any agency, from any source, and inactive when it holds none. The
pass keeps this only on a row that carries a nomination's id, whose
`metadata.source` is `congress_nominations` or `plum_book`, with no
`source_ids.congress_gov` and no `metadata.merged_into`, and only when the run
resolved a nominee to it or changed an edge of it. It never writes `is_active` on
any other row: a member's, a legislator's, a candidate's, a Wikidata head's. So
Dan Bishop's and Michelle Steel's rows stay as the congress pipelines left them.

**The rows named after laws** (FIX-1491). Until cc-459 the pass read Wikidata's P457,
"foundational text", as a deputy head, and on 2026-05-09 it wrote 18 laws as
officials: "Judiciary Act of 1789", Deputy Head of DOJ. Nothing writes them any more:
the run asks only for P488, and a P457 statement plans nothing. Two files remove what
is left.

- `scripts/fix1491-read-statute-row-references.sql`, read-only: the victims by their
  P457 edge, any guard each fails, every store that can hold an official's id with its
  role and count, and the hash `fix1527-read-after-apply.sql` gives as
  `statute_rows.hash`.
- `scripts/fix1491-delete-statute-rows.sql`: one atomic block. A row in a `refuse`
  store stops it and nothing is deleted. A foreign key to `officials(id)` that the
  file does not name counts as `refuse`, read from `pg_constraint` when it runs.
- **Run the delete once a database, under the gate, with the read before and after.**
  The command is in the file's header. The clone's ran on 12-25: 18 officials, 18
  edges, 17 search rows, 18 sitemap ids and one queue row. **Prod's ran the same day,
  with the same counts (cc-474, below). It is done on both.**
- **Then refresh the agency pages** when its NOTICE counts any in
  `agency_page_cache` (9 on the clone): `scripts/fix1520-refresh-agency-pages.sql`.
  Until then those pages list a law with a link to no page. Since cc-504 the 06:00Z
  daily does it anyway: run the file only for a refresh out of turn.

**The switch.** The run writes only while `pipeline_state`
`agency_leadership_apply` reads `{"enabled": true}`. With no row, any other
value or a failed read, it is dry: it asks, decides, and writes only its own
`data_sync_log` row. That row reads `complete`, 0 inserted, 0 updated,
`metadata.dry_run: true`, and carries the counts in `metadata.plan` and the
heads in `metadata.current_heads`. The canary reads it as fresh:
`check_rollup_freshness` asks only for `status = 'complete'`.

- **To read a plan:** `--dry-run --plan <file>` writes it whole, and `--dry-run`
  holds whatever the switch says. `heads` gives each agency's verdict and every
  condition it failed; `rows` and `edges` give each write `before` and `after`,
  and an edge's `why` names its end. In the counts, `open` is a new open edge,
  `end` closes one, `reopen` opens an ended one, and `restate` changes only its
  other values. `nominee_rows` lists the officials rows Pass 2 inserts or adopts.
- **To read who a nominee was taken for:** `nominees` in the plan file has a line
  for each nominee no row carried the id of. `same_name` is every row of that
  name, with its source, role, `is_active` and `appointed_here`; `took` is the
  row taken, or null when one is inserted; `old_rule` is the row the rule before
  cc-461 would have taken. The log row carries the counts: `plan.nominees`,
  `same_name_elsewhere` (nominees with a same-name row the rule refuses) and
  `ambiguous_name` (two or more same-name rows appointed at the agency).
- **A run that changes nothing** plans 0 rows and 0 edges. Two runs over the
  same answers must read so: the second write nothing.
- **To put back the PLUM records the first prod run wrote over:**
  `pnpm --filter @civitics/data data:agency-leadership:plum-restore`, and on prod
  `pnpm run data:agency-leadership:plum-restore:prod` from the primary's
  `packages/data`. It reads that run's committed plan file and writes
  `metadata.plum_book` where the stored edge is still the confirmation the plan
  wrote and carries no record. It writes no end: the pass's next run does. Dry
  without `--apply`, and each pair it skips is named with its reason. It is run
  once a database, before the import next writes: a week when PLUM's file changes
  brings PLUM's records back by itself. The prod key takes the claim as
  `data:agency-leadership:prod` does. **Both databases' ran on 12-25: it is done.**
- **To revert:** delete the switch row (`scripts/fix1527-agency-leadership-switch-off.sql`,
  the command is in its header), and the next run is dry. What an applied run
  wrote stays; its plan file holds every value it replaced.
- **By hand on prod:** `pnpm run data:agency-leadership:prod -- --dry-run --plan <file>`
  from the primary's `packages/data`. Without `--dry-run` it applies, so run it as
  the `--then` of `session:wait-for-gate:prod`: it uses that claim, takes its own
  when there is none, and is refused while somebody else holds the session.

**On the clone (cc-459, 12-23 06:13Z).** The first applied run left six current
heads: Hegseth (DOD), Wright (DOE), Rubio (DOS), Zeldin (EPA), Warsh (FRS) and
Rollins (USDA). It wrote 46 officials rows and 46 Wikidata edges, reopened 172
nominee edges and gave the 72 people confirmed on 12-20 one each. The 18 statute
rows did not change.

**On the clone (cc-461, 12-24 01:34Z).** The pass read 532 confirmations against
265. It inserted 72 people and took 186 rows by name: 181 PLUM Book rows, and 5
candidates' rows the PLUM Book import had already placed at the agency.
Later confirmations ended Noem (DHS, 2026-03-23), Bondi (DOJ, 2026-08-08) and
Chavez-DeRemer (DOL, 2026-09-30). The six heads are the same. Four of them now
stand on two rows: DOD, DOE, DOS and EPA. A repeat run wrote nothing.

**On the clone (cc-464, 12-24 04:45Z).** The pass keeps 546 confirmations: the 532
and Agriculture's 14, each on a new row. Rollins's stands beside her Wikidata
row, so USDA is the fifth agency whose head is on two. Five titles lost a
trailing comma. The six heads and the three endings are the same, and a repeat
run wrote nothing.

**On prod (cc-466, 12-24).** The switch row was written at 07:47:42Z, inside the
claim 07:47:37Z to 07:47:43Z, from `scripts/fix1527-agency-leadership-switch-on.sql`.
The first applied run held its claim from 07:47:53Z to 07:50:06Z and made 983
writes, 0 failed: 142 nominee rows inserted, 203 taken by name, 73 other row
changes, 142 nominee edges added and 377 changed, 46 Wikidata edges changed. The
six heads are the clone's six, and 13 people stopped reading as head. A dry run
right after planned nothing. The weekly run (Saturday, about 22:31Z) applies on
its own from now on. `scripts/fix1527-read-after-apply.sql` reads the state; the
plan and both readings are in `docs/audits/2026-12-24-agency-heads-prod-first-run.md`.

- **A nominee who took a row switched it active,** until cc-469. On prod 44 PLUM Book rows went
  from inactive to active, Pamela Bondi's "ATTORNEY GENERAL" among them although the
  same run ended her edge.
- **A nominee's edge replaced a PLUM Book edge, its recorded end included,** until
  cc-469. 21 edges PLUM had ended read open after that run; for nine, PLUM's end was
  in the confirmed post itself (Susan Monarez, CDC, 2025-08-27). The
  restore and the run after it ended those nine on 12-25 (cc-474, below).
- **Two edges read ended on 12-24 with the end unknown:** Charlotte Burrows (EEOC) and
  Martin J. Gruenberg (FDIC). They were open and no source has an end.

**On the clone (cc-469, 12-25 02:24Z to 02:26Z).** The first run changed no edge and
ten rows: eight confirmed people switched on, whom the PLUM Book import's name link
had switched off, and the two rows of Bondi and Chavez-DeRemer off. The restore wrote
201 of the file's 203 records. The run after it ended eleven people on PLUM's day:
Gentin (DOC), Griffith (DOE), Bondi (DOJ), Chavez-DeRemer (DOL), Rubinstein (DOS),
Monarez (HHS), Cassidy (HUD), Nieh (NRC), Mulligan (SBA), Faulkender and Long
(TREAS). Bondi's end moved from 2026-08-08 to 2026-04-03 and Chavez-DeRemer's from
2026-09-30 to 2026-04-20. Nine of the eleven rows went inactive; Griffith and Long
hold another open post. The six heads are the same, and a second run wrote nothing.

**On the clone (cc-470, 12-25 02:53Z to 02:57Z).** The CFPB's one confirmation, Brian
Johnson, Director, 2026-12-20, on a new row. It is not marked `is_head`: the Senate's
title is "Director, Bureau of Consumer Financial Protection" and Wikidata's office is
"Director of the Consumer Financial Protection Bureau". Then Pritzker's row and edge.
The six heads are the same, and a second run after each wrote nothing.

**On prod (cc-474, 12-25).** Four writes on Craig's go, each inside its own claim, 0 failed:

| what | the claim | what it wrote |
|---|---|---|
| the restore | 06:37:59Z to 06:38:15Z | 203 records of 203, one key each |
| the applied run | 06:42:47Z to 06:43:39Z | 40 writes: 1 row in, 26 changed, 1 edge in, 12 changed |
| the statute rows' delete | 06:44:04Z to 06:44:12Z | 18 officials, 18 edges, 18 sitemap ids, 17 search rows, 1 queue row |
| the agency pages' refresh | 06:44:36Z to 06:44:48Z | 140 pages, 57 of them changed |

The run ended the clone's eleven people on PLUM's day, stored Johnson at the CFPB and gave
Pritzker's row and edge their title and dates. It switched 15 rows on and 9 off. Of 533
confirmations 521 are open, the six heads are the same, and no row it keeps disagrees with
its appointments (`held_rows` reads 0 and 0). A dry run after it planned nothing. The
readings and the plan are in `docs/audits/2026-12-25-agency-heads-prod-plum-ends.md`.

- **A person's own page does not show PLUM's end.** The end is on the appointment. A PLUM
  Book row that carries a nomination's id has no dates, so its page reads "Former" and
  "dates not on record".
- **An agency's Leadership list can leave someone out.** `get_agency_page_live` takes 100
  appointments in no order; on the clone Justice has 872 and HHS 634.
- **The pass gave Erica Schwartz's row its nomination id again** whenever the state import
  had dropped it. It is a state representative's row, taken on 12-24. From cc-476 the
  OpenStates writer merges `source_ids` as it does `metadata` (FIX-1550): the first pass run
  after the landing may name it under `adopts` once more, and none after that.

**What a PLUM Book row reads** (FIX-1548, cc-475). `pipelines/plum-book/` runs before
this pass in the weekly block. `plan.ts` decides what it writes, `agencies.ts` matches
the agency, `resolve.ts` the person, `index.ts` runs it.

- **The lead record.** Of a person's occupancies at agencies of ours: the current one
  with the newest start, else the one with the newest end; a tie goes to the first in
  the file. On every import the row takes that record's `role_title`, `is_active`,
  `term_start` and `term_end`, where one differs. So a page prints "Term: Feb 1, 2025 →
  present", or both days once PLUM has the end.
- **The import keeps only its own rows,** `metadata.source` `plum_book`. It never writes
  these values on a row that carries a nomination's id (this pass keeps it), a
  `source_ids.congress_gov` or a `metadata.merged_into`. A row of any other source that
  its name match reaches gets the `plum_id` and nothing else.
- **PLUM gives some people two ids or more, most often one a post.** The other ids find
  the row by name, and the row reads the records of all. It stores one id, and keeps the
  one it has while that id is in the file.
- **A person the file no longer lists** stops reading as serving (FIX-1549, cc-476). When
  no id of a row the import keeps is in the file, and the row has no open appointment at an
  agency, from any source, once the sweep has run, it goes `is_active` false. Its title and
  dates stay. A row that still holds one stays active, and so does one whose person the
  file has only at an agency we have no row for.

**One person, one row** (FIX-1549, cc-476). Among the people new to us in a run, ids that
share a name at one agency are one person: they get one row, under the lead record's id.

- **The same name at two agencies is not joined.** Each agency's ids get their own row. The
  plan's `names_on_two_rows`, and a line the run prints, name them. An id whose own posts
  are at two agencies is joined with nobody.
- Rows earlier imports split are not merged (FIX-1440).

**Which row a name takes** when no row carries the person's PLUM id. Sitting members of
Congress are dropped first. Then:

| rows of that name left | the import |
|---|---|
| one, a PLUM Book row or a confirmation's (`congress_nominations`) | takes it |
| one, of any other source: a candidate's, a legislator's, a judge's, a former member's, a Wikidata head's | takes it only when it is already appointed, open or ended, at one of the person's agencies. Else inserts a row, and lists the pair in `refused_by_name` (FIX-1555, cc-482) |
| two or more, some already appointed at the position's agency | takes one of those: a confirmation's first, then a PLUM Book one, then any other, the oldest within a kind. Never a Wikidata head's |
| two or more, none appointed there | inserts a row, and counts the person in `name_ambiguous` |
| none | inserts a row |

This is the nominee's rule above, for the same reason: a name alone is not a person. The
plan's `taken_by_appointment` lists each person taken for being appointed there, with the
row. `refused_by_name`, in the plan and in the log row, lists each pair refused: the name,
the agency and post, and the other row's id, title, state and source. Some are one person;
the list is for whoever links them. A row that already carries a `plum_id` is found by that
id, whatever its source, so nothing tied before cc-482 comes untied by itself ("Untying a
post put on a row by name", below).

**Whose edge the import writes** (FIX-1543, cc-475). It reads the stored edge of every
pair before it writes one.

| the pair holds | the import |
|---|---|
| nothing | inserts its edge |
| its own edge | updates it when a value it sets differs, other than `source_date`; a key it does not set stays |
| a confirmation | writes `metadata.plum_book` when PLUM's record differs, other than in `source_date`, and nothing else |
| a Wikidata head's edge, or any other source's | writes nothing |

**Which agency a PLUM position is at** (FIX-1545, cc-475). The name behind the title's
last comma is compared as an organization's is above: "U.S." and "United States" left off
both sides, an acronym as it is, and a name two agencies fit goes to neither. Four names
go through `AGENCY_ALIASES` in `agencies.ts`, asked last, and only of a row with that
acronym and that name:

| the file writes | our row |
|---|---|
| OFFICE OF THE SECRETARY OF WAR | DOD |
| EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF MANAGEMENT AND BUDGET | OMB |
| EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF THE NATIONAL CYBER DIRECTOR | ONCD |
| U.S. ACCESS BOARD (ARCHITECTURAL AND TRANSPORTATION BARRIERS COMPLIANCE BOARD) | ATBCB |

The Army, the Navy, the Air Force and the White House Office match nothing: we have no
row for them. The plan file's `unmatched_segments` lists every name left, with its
occupancies; the log row's `metadata` has `unmatched_segments` and
`unmatched_occupancies`. On 12-25 they read 121 and 1,538.

**The import's switch** (FIX-1549, cc-476). The import writes only while `pipeline_state`
`plum_book_apply` reads exactly `{"enabled": true}`. With no row, any other value or a
failed read it is dry: it writes only its own log row, marked `metadata.dry_run`, with the
plan's counts in `metadata.plan`. It does not store the file's version, so the next run
sees the same file as new and plans it again. This holds on every database: a clone with
no switch row is dry too.

- **On and off:** `scripts/fix1549-plum-book-switch-on.sql` and `-off.sql`, one row each;
  the commands are in their headers.
- **To revert:** run the off file, and the next run is dry. What an applied run wrote stays;
  its plan file holds every value it replaced.

**The import's dry run.** From `packages/data`:
`pnpm run data:plum-book --force --dry-run --plan <file>`. `--dry-run` holds whatever the
switch says. Without `--force` an unchanged file is skipped and no plan is written. In the
plan:

- `counts` first. `rows.insert` is people, `rows.ids_joined` the ids saved by joining.
  `rows.activate` and `rows.deactivate` are people whose page changes between Former and
  serving, `rows.dropped` those of them the file no longer lists; `rows.dates_only` gain a
  day and nothing else.
- `rows` and `edges` give each write `before` and `after`; `rows_to_insert` and
  `edges_to_insert` the new ones; `records` what is put beside a confirmation; `stale`
  what the sweep ends.
- `left_alone` names the pairs another source holds, by source.
- A second run over the same file plans 0 of everything.

**By hand on prod:** `pnpm run data:plum-book:prod -- --force --dry-run --plan <file>` from
the primary's `packages/data` takes no claim. Without `--dry-run`, run it as the `--then` of
`session:wait-for-gate:prod`: it uses that claim, takes its own when there is none, and is
refused while somebody else holds the session. `--force` here means "read a file whose
version is stored"; it does not claim over live writers.

**On prod (cc-479, 12-25). The switch is on.** Craig read the forced dry plan first. Then
four commands, each through the gate with its own claim, 0 failed:

| what | the claim | what it wrote |
|---|---|---|
| the switch row | 09:26:35Z to 09:26:41Z | `plum_book_apply` |
| the import, forced | 09:26:51Z to 09:30:43Z | 10,148 writes: 1,080 people and 1,189 appointments in, 7,664 rows and 77 of its own appointments changed, 134 records beside confirmations, 4 appointments swept |
| the pass | 09:33:33Z to 09:34:40Z | 8 writes: Reitz, Slater (DOJ), Makary (HHS) and Caggy (DOD) ended on PLUM's day, their rows inactive |
| the agency pages' refresh | 09:35:00Z to 09:35:12Z | 140 pages, 41 changed |

821 rows went from Former to serving and 1,436 the other way, 156 of them people the file
dropped. PLUM Book rows that read inactive while their person serves went from 817 to 0;
19 rows of other sources still do. Defense holds 520 PLUM appointments, 396 open, and
Agriculture 520 and 365. A second dry run of the import and of the pass planned nothing.
The plan and the readings are in `docs/audits/2026-12-25-plum-book-prod-first-import.md`;
`scripts/fix1549-read-plum-book.sql` reads the state.

- **That run took other people's rows by name alone:** until cc-482 the import took the one
  row of a name, whatever its source. 46 on prod gained a PLUM id, 32 candidates and 14 state
  legislators or judges, and 33 of them a post at one of the six agencies. Some may be two
  people. What was tied then stays tied until it is untied, below (FIX-1469).
- **A week PLUM's file changes is now imported unattended** on Saturday, about 22:31Z, and
  the pass follows it in the same block. Nothing refreshes the agency pages after it.
- **A forced import by hand takes about 4 minutes there** when there are 10,000 writes, and
  one minute dry. `--expected-minutes 6` held it.
- **Neither table needs a hand vacuum.** Autovacuum took `officials` six seconds after the
  import; `entity_connections` keeps its dispatched row.

**On the clone (cc-475, 12-25 05:53Z to 06:00Z).** The forced import of the file of
2026-10-12, over the same file: 1,298 people in, at six agencies (DOD 592, USDA 571, OMB
82, ONCD 27, ATBCB 14, CPSC 12), and 1,406 edges. 7,648 rows changed: 757 on, 1,294 off,
1,318 titles, 4,875 only their dates. 38 confirmations gained a record; 0 of the import's
own edges changed, and no other source's row or edge did. It took 85 s. Officials who read
inactive while PLUM has them serving went from 757 to 10, none of them a PLUM Book row:
four candidates, five council members and a judge whose name PLUM shares. The pass after
it ended one confirmation, James Caggy's (DOD, 2026-05-09), and took no edge back. A
second import and a second pass wrote nothing.

**On the clone (cc-476, 12-25 07:54Z to 08:01Z).** The 1,298 rows cc-475's import had
inserted were deleted first, with their edges and nothing else referring to them, so the
six agencies' people were new again. The forced import of the same file then put in 1,081
rows and as many edges: 187 names that had come in on 397 ids took one row each at an
agency, 210 fewer rows. Three names stand on two new rows, at two agencies each: Abby McHan
(OMB, USDA), Isabella D'Antonio (DOD, ONCD) and James Bishop (OMB, DOD). Six people the
Senate confirmed took the confirmation's row, by seven ids, and PLUM's record went beside
each: Rollins (USDA), Anderson, Matthews, Bass, Payne and Powers (DOD). The 173 active rows
PLUM no longer lists went inactive; no active PLUM Book row is without an open appointment.
26 more names were inserted beside stored rows of the same name, none of them appointed at
that agency. The pass after it planned nothing, and a second import and a second pass wrote
nothing. The import took 78 s, most of it reading, and 26 s when nothing differed.

**What a PLUM week writes** (cc-476; by the code and its tests, since no new file has come).
When PLUM's file changes, `source_date` moves on every record, and that alone is no
difference: an edge, or the record beside a confirmation, is written only when something
else in it changed, and then takes the file's day. So an edge's `source_date` is the day of
the file that last changed it, not of the last file read; that is
`pipeline_state.plum_book_state`. Rows change only where a person's lead record did, or
where the file dropped them. Until cc-476 such a week rewrote all of the import's own
edges, about 9,300, and the record beside some 325 confirmations; before cc-475 it also
wrote over 278 confirmations and switched 41 nominees' rows off.

**Three people on prod the restore does not reach.** Reitz's, Slater's and Makary's
pairs were already confirmations before prod's first run, taken by an older one. Of
PLUM's record only the end was left, in the `ended_at` column, and that run cleared
it: its plan file has the three days as `before.ended_at`, and no start to judge them
by. The import of 12-25 09:26Z brought PLUM's record for each, and the pass after it
ended all three (cc-479, above). Until then they read as serving. Molinaro's confirmation
on prod is on a row of its own, apart from PLUM's.

**Untying a post put on a row by name** (FIX-1469, FIX-1534, cc-490, cc-500, cc-502). Until cc-461 and
cc-482 the nominations pass and the import took a candidate's, a legislator's, a council
member's or a judge's row by name alone. Prod held 197 such rows and the clone 135. **Both are
untied: prod on 12-27 (below), the clone on 12-26.** What is left on prod is the 52 pairs read
as one person.

- **The input is one reviewed file,** `docs/audits/2026-12-26-name-tied-pairs.tsv`: a line a
  row, `same`, `unknown` or `not_same`. `same` needs a page that ties the row's person to the
  post. A name is not evidence, and a state in common is a hint. Change a verdict in the file
  and commit it.
- **When the store has moved since,** fill the file again from a new reading: the verdicts
  stay with their pairs, and a new pair comes in `unknown`, not read. Until cc-507 the weekly
  CourtListener run moved it: it wrote a judge's `source_ids` whole, so the PLUM id went and
  the appointment stayed (FIX-1566).
  `node scripts/db-query.mjs --prod --raw --timeout 30s --file scripts/fix1469-read-name-tied-rows.sql > <read.txt>`,
  then `node scripts/fix1469-name-tied-pairs.mjs facts --read <read.txt> --tsv <file.tsv> --out <file.tsv>`.
- **Write the SQL from it:** `node scripts/fix1469-name-tied-pairs.mjs untie --tsv <file.tsv> [--unknown] --out <file.sql>`.
  It lists the `not_same` rows, and the `unknown` ones with `--unknown`; never a `same`.
  `scripts/fix1469-untie-name-tied-rows.sql` is its template and refuses to run as it is.
- **What it does,** in one transaction: takes `plum_id` and `congress_nomination_id` off each
  row, deletes its `plum_book` and `congress_nominations` appointments, and sets `is_active`
  to what the row's own source says. A candidate's and a state legislator's is true, a
  judge's is true while there is no `term_end`. A member's and a merged row's is not written.
  Nor is a council member's: nothing stores the council's roll, and Legistar's bills and meetings run by hand
  only. The output names each mark it left.
- **It refuses,** and writes nothing, unless every row still has the name, source, source
  key, both ids and number of appointments the file says. A second run finds nothing.
- **Keep its output, all of it,** stdout and stderr in one file (`> <untie-output.txt> 2>&1`
  in Git Bash; PowerShell's `>` writes UTF-16, which the restore cannot read). A line a row,
  `FIX-1469 removed {…}`, holds the whole of what it took, and the restore is written from it.

**The order after it:** `data:plum-book --force`, agency-leadership, **the restore**. The
agency pages follow at the next 06:00Z daily (FIX-1520), or at once by
`scripts/fix1520-refresh-agency-pages.sql`. The first two give each appointee a row of their
own, or the PLUM Book row of theirs already at that agency. Search and the connection counts
follow by their own schedules. One agency's stored appointment count, the FTC's, stays one too
high until something else is written there: `refresh_agency_staffing_rollup` looks for new
appointments, not for deleted ones.

**The restore: a post nothing put back** (cc-500). An appointee PLUM's file no longer lists
does not come back by the import. On prod that was 31 posts, every `unknown` untied too:
people of the last administration, all gone by 2025-01-20.

- `node scripts/fix1469-name-tied-pairs.mjs restore --removed <untie-output.txt> --out <file.sql>`
  writes the SQL. The untie's output is its only input. A line that is not as the untie prints
  it refuses the whole file, and so does a count that is not the untie's own. Its template is
  `scripts/fix1469-restore-untied-posts.sql`. Run the file as the untie is run.
- **The store decides what is missing.** Nothing is written where a post stands at that agency
  on the person's own row (the one whose `source_ids` has the post's PLUM or nomination id), on
  a post that carries that id itself, or on a PLUM Book or a confirmation's row of the same
  name. The import puts several PLUM ids of one person on one row and stores one of them, so
  the stored id alone would miss 17 of the clone's 115 and make those people twice.
- **What it makes:** the row the source's own writer would insert, `metadata.restored_by`
  `FIX-1469` added, and the appointment with every value it had but its id, its official and
  `derived_at`. An ended post makes a row that is not active. One person's id is one row, and
  two ids are two people whatever the name. The name is written as the untied row had it, where
  PLUM's is often in capitals.
- **It refuses,** and writes nothing, when an untied row holds a federal post again, when an
  agency is gone, when a person's id is on two rows, or when an appointment does not read back
  as it was. A second run inserts nothing and says so.
- **It prints** `back`, `replaced` or `twice` for each post it left, and each row and
  appointment it inserts, whole. Keep that output too: it is what undoes the restore. The posts
  it found by name only are named at the end, to be looked at.
- **After it,** a forced import and a pass leave an ended post's row alone: its id is in no
  record of the file, and the import's sweep closes open posts only. An open post would be
  ended by the next import when PLUM does not list it. An ended appointee's row is not in
  search, as no other's is.

**What it loses.** None, once the restore has run. A post is left out where the same person has
another one at that agency, since the table keeps one a person and agency: six on the clone
and twelve on prod, Stephanie Nguyen's at the FTC among them.

**A pair that is one person is better left tied:** the person linker joins an appointee's row
only to a member of Congress or to the president (§Person links), so a candidate's would be
lost to it. An untied row of a former member's filing is no longer held by
`promote-former-members.ts` for carrying a `plum_id`, and a manifest made before the untie is
refused for such a row (`plum_id_moved`).

**On the clone (cc-490, 12-26).** With `unknown` included: 108 rows, 95 PLUM ids, 5
nomination ids and 115 appointments off, 26 marks back to active. Every other officials row
and appointment hashed the same. The forced import then made 81 rows, with 80 pairs in
`refused_by_name`, all of them the rows just untied; the pass made 2 and put 3 confirmations
back beside PLUM's record. No untied row was taken again, the 27 `same` rows did not change,
and a second import and a second pass wrote nothing. The person linker's plan is the same
before and after.

**The restore on the clone (cc-500, 12-26).** Prod's 31 posts, put on the same 31 rows, untied
and restored in one transaction that was rolled back: 31 rows and 31 posts, no untied row
holding one, and everything else hashing the same. Three made pairs went through the whole
order for real, a second import, pass and restore wrote nothing, and they were taken away.

**On prod (cc-502, 2026-12-27).** On Craig's go, with `unknown` included. Five commands, each
through the gate with its own claim, 0 failed:

| what | the claim | what it wrote |
|---|---|---|
| the untie | 01:38:04Z to 01:38:15Z | 145 rows: 154 appointments, 124 PLUM ids and 4 nomination ids off, 51 marks back to active |
| the import, forced | 01:38:40Z to 01:39:16Z | 85 people and 85 appointments in, 28 rows, 27 of its own appointments and 1 record changed |
| the pass | 01:41:37Z to 01:42:31Z | Erica Schwartz (HHS) and Michael Vance (DOS) in, Matthew Harvey's (DOJ) and Matthew Anderson's (NASA) confirmations put on their PLUM Book rows |
| the restore | 01:42:46Z to 01:42:53Z | 31 rows and 31 posts |
| the agency pages' refresh | 01:47:09Z to 01:47:22Z | 140 pages, 34 changed |

Of the 154, 111 are back, 12 gave way to another post of the same person at that agency, and 31
were restored. Four posts had stood on two rows each, so they are 150 posts. No untied row was
taken again, the 52 `same` rows did not change, and a dry run of the import and of the pass
after it planned nothing. The import took 36 s, not the 4 minutes of a run with 10,000 writes.

- **Nine posts that read as ended on the old row are open again,** because PLUM lists the person
  as serving: the import had closed them on the old row, three of them on 12-25.
- **Fifteen marks were left:** 13 council members' and two merged FEC rows'. Mark Washington's
  (Austin) reads active, and nothing here can say whether it should.
- **To undo it:** the untie's own lines are `docs/audits/2026-12-27-untie-prod-removed.txt` and
  the restore's `docs/audits/2026-12-27-untie-prod-restored.txt`. No script puts the first back;
  each line holds the row's ids, its mark and its appointments whole. The readings and the runs
  are in `docs/audits/2026-12-27-untie-prod.md`.
- **A `same` pair later read as two people:** fill the file again from a new reading, which leaves
  the untied pairs out, change its verdict and run the order again. An untied pair later read as
  one person has no script.

### Who is a state's governor (governors) (FIX-1551, cc-477, cc-480, cc-482, cc-491)

`pipelines/governors/` runs in the nightly's daily block (the fec phase, after
the OpenStates people), and by hand as `pnpm --filter @civitics/data
data:governors`. It covers the 50 states, the District (its mayor) and the five
territories. `rule.ts` says who is governor on a day, `plan.ts` what to write,
`wikidata.ts` asks, `same-person.ts` reads the lists, `index.ts` runs.

**Where it is on.** The clone, since cc-482, and prod, since cc-483 (below, "The switch").
`scripts/fix1551-read-governors.sql` reads the state of either, before and after a run.

**The source is Wikidata's office:** each person's own statement of holding the
governorship (P39). cc-477 read three sources for the fifty on 2026-12-25
(`docs/audits/2026-12-25-governors-evidence.md`):

| source | named today | how soon it knew of the last 11 changes |
|---|---|---|
| Wikidata, the office | 50 | 3 before the day, 4 within four days, 4 after 159 to 167 days |
| Wikidata, the state's page (P6) | 47 right, 3 a former governor | 1 before the day, 5 within 17 days, 3 after 297 to 324 days, 2 never |
| OpenStates' files | 48 | 10 of them 219 to 603 days late, one not yet |

**The rule, by date.**

- Of the statements that began on or before the day and have not ended by it, the
  one that began last. An end on the day itself is over: the successor starts that
  same day. When two are in force the plan names both.
- A deprecated statement and one with no start are not read. That is what keeps
  out Maryland's television governor.
- A start that is only a year or a month counts from its first day, and
  `term_start` is then null.
- Nobody in force: the jurisdiction has no governor that run, and is named.
- A jurisdiction Wikidata does not answer for, one with no office or whose office
  has no holder at all, and one whose governor it does not describe, is not
  decided. Its rows stay as they are, and the log row names it under `unread`.
- Whoever starts after the day is listed (`coming`), and gets no `officials` row before
  their day. The first of them is kept on the office's row ("Who takes office next", below).

**The check that decides nothing.** The state's own page is read in one query and
printed where it names another person or another day (`checks`; `page_differs` in
the log row). On 12-25 that was Indiana, New Hampshire and North Dakota on the
person, South Dakota, Vermont and West Virginia on the day; and, outside the
states, the District (its page names nobody in force), American Samoa and Puerto
Rico (the page has the year only).

**The row.** One `officials` row a governor, this pass's own:

| column | value |
|---|---|
| `metadata.source` | `wikidata_governors` |
| `source_ids.wikidata_id` | the Q id. With the jurisdiction it is the key |
| `role_title` | Governor; the District, Mayor |
| `governing_body_id` | the jurisdiction's one body of type `executive`, "Office of the Governor of Illinois", made once |
| `party` | the legislators' `mapParty`, over Wikidata's preferred statement, else those still in force. Two parties at once give null and a line in `two_parties`: Puerto Rico's governor is a Republican and of the New Progressive Party |
| `last_name` | the family name Wikidata gives, when the name ends in it. Null for Guam's and American Samoa's |
| `term_start`, `tier`, `is_active` | the statement's day; `elected`; true |

`metadata.state` is not set. The weekly elections pipeline reads it, so it will
give the governors of Kentucky, Louisiana, Mississippi, New Jersey and Virginia the
federal election day in `next_election_date`. No page shows that column.

**The end.** A stored governor who is no longer the answer reads `is_active` false.
`term_end` is the statement's day, once it has come; else the day before the next
holder's start; else null, named under `end_unknown`. It is worked out again each
run, so a day Wikidata adds later fills it in. A sitting governor's end written in
advance is not stored.

**A change takes two days** (cc-482). Anyone can edit the page the answer comes from, and
the pass runs unattended. So in a state with a stored active governor, a new person is
written, or the stored one ended, only when the last completed run of an earlier day (UTC)
said the same: that person in force that day, or listed to come with a start on or before
today; for an end with nobody after, nobody in force that day.

- **Otherwise the change is `held`.** Nothing of that state is written, but for its office's
  `next_holder`, which has a rule of its own (below). The next day's run
  writes it if it still stands, and if the page was put right in between, nothing ever was.
- **Not held:** a state with no active governor stored, so the first run writes all 56; a
  governor-elect the day before's run had listed, who is written on their day; another
  party, day or name of the same person.
- **What is compared** is the log row's `metadata.answers`: for each state the Q id in
  force, and the Q id and day of each one coming. A dry run's row counts. A run with
  `--as-of`, a failed run and a run of the same day do not. A row from before cc-482 has no
  `answers`, and then, as when the log cannot be read, every change is held.
- **To read a hold:** `plan.held` counts them and `held` in the log row has a line each,
  "MI: Gretchen Whitmer is stored, Wikidata now has … (Q…) since …; the run of … had Q…".
  A state that is held is in neither `governors` nor `nobody`. A true change is held one day.
  One that is held again and again means Wikidata's answer differs each day, or that no
  earlier day's run is being read: `earlier_day` in the log row names the one that was.

**Who takes office next** (cc-491). The office's `governing_bodies` row keeps
`metadata.next_holder`, `{"name", "wikidata_id", "starts"}`, for the state's page to print.
The column's other keys are left as they are; nothing else writes it for an `executive` body.

- **Written** when Wikidata lists somebody with a start after the run's day, and the last
  completed run of an earlier day listed the same person, by the same name, on the same day.
  Of several to come it is the first. A start known only as a year or a month is not
  written, because the page prints a day, and nor is a person with no name.
- **Kept** while Wikidata still lists the one stored, also when no earlier run can be read.
- **Removed** when another person, name or day is listed (that one is written the day after,
  if it stands), when nobody is, and on the day itself, by the run that writes the governor.
- **In the log row:** `plan.next_holder` counts `write` and `remove`, and `next_holder` has a
  line each, "CA Xavier Becerra 2027-01-04" or "CA none". `answers` keeps the name of each
  one coming since cc-491; a row from before has none and is no earlier word, so the first
  keys come with the second day's run.

**Where a governor shows** (FIX-1554, cc-491). One reader, `readGovernors` in
`apps/civitics/src/lib/governor.ts`, by `metadata.source`, `is_active` and the jurisdiction,
never by a title: on the clone five of the Postal Service's board are titled Governor too.

| place | what it shows |
|---|---|
| `/jurisdictions/<id>` of a state, the District or a territory | a section Governor, or Mayor, above "Your status": the card, "Since …", the office's page, and "Takes office January 4, 2027: … Source: Wikidata." until that day comes in the place's own time zone |
| My representatives (the graph's YOU node, `/desk`) | the governor of the user's state, first among the state's officials, also for a user with only a saved state. No alignment is computed |
| `/officials` | all 56, in the page's own list since cc-501 (FIX-1565) |
| the sitemap | all 56, beside the stored set |
| the governor's own page | indexed, though the row has no vote, money or connection; where donors would be, that state campaign money is not loaded (below) |
| `/search`, the office's page | as before |

- **The state's page reads the governor live,** not from `jurisdiction_page_cache`, which
  the daily refreshes once a day (FIX-1520). The page is kept 300 seconds and so is each
  read on it, so a change can take two visits and about ten minutes to show.
- **A failed read** is a degraded read there: that render is not kept. In My
  representatives it costs the governor alone, and the log has
  `[user-representatives:governor] governors not read`.
- **On the day of a change** the "Takes office" line goes at the place's midnight, and the
  page names the one leaving until that day's nightly, at about 21:05Z.

**State campaign money is not loaded, and the page says so** (FIX-1561, cc-496). The donor
figures are the FEC's, federal races only. `isStateOfficeRow`
(`apps/civitics/src/lib/state-office-money.ts`) picks the rows by source, never by title: a
governor's, and one with an `openstates_id` and no bioguide. On those the Donations tab, the
two money figures and the directory's card say "State campaign money isn't loaded yet" where
they had a zero, and a list of federal donors has one line under it. The day a state's money
is loaded, that file is what changes.

- **The robots tag** is `pageIndexed` (`official-page-outcome.ts`): a governor's empty page is
  indexed, every other empty row's is `noindex`. What the page reads for an empty row is
  `official_is_content_bearing`'s alone, so a governor's page still skips
  `get_official_page` and the donor rollup.

**What the pass never does to another row.** It writes `wikidata_governors` rows
and `executive` bodies, and nothing else. A row of another source that carries the
same Q id, bioguide or FEC candidate id is listed under `same_person.by_id`, and one
that shares only the name under `by_name`. Nothing is linked, merged or taken: the
lists are for the person linker, under supervision.

**Only this pass reaches the row** (cc-482). A governor's row is active, `elected`, and
carries a Q id and a name other people have, so a pass that looks a row up by either could
take it. Each of these leaves it out of what it reads, by `isGovernorsSource`
(`packages/data/src/lib/governors-rows.ts`), and so decides as with no governor stored:

| the pass | looks a row up by | without this it would |
|---|---|---|
| the PLUM Book import (`plum-book/index.ts`) | name | give the Governor of Tennessee the post of a federal employee named Bill Lee |
| agency-leadership, a nominee (`resolveNominee`) | nomination id, then name | list the governor beside a nominee of the name, and take the row once it held a post there |
| agency-leadership, the heads (`officialsByQid`) | Q id | give Deb Haaland's governor's row a second Interior appointment, when it is read last |
| LittleSis (`indexOfficialsByLastName`) | surname and first name, only to count who shares one with an official: a tie needs an id (FIX-1469), and a governor's row can be tied by its Q id | count a person as sharing the governor's name; since cc-549 nothing of that is stored |
| the former members' script (`buildNameIndex`) | name | print a name collision that no pass above can have |

agency-leadership's recovery lookup, after an insert that failed, asks for the head's Q id
among its own rows. Until cc-482 it asked for any row of the name.

**A new pass that looks an `officials` row up by name or by Q id** calls that function on
what it read, before it decides, and joins this table with a test: with a governor's row in
the read, its answer is the one without.

- **The elections pipeline** reads every active row and writes five columns of its own:
  `current_term_start`, `current_term_end`, and the three about the next election.
  This pass reads none of them.
- **The person linker** (`person-links.ts`) prints a Q id on another source's row and links
  nothing by it. It was left as it is: the print is what a reader needs to join the two.

The OpenStates, Legistar and CourtListener writers find a row by their own source's
id; the member linker, the former-member flip and the candidate promotion need a
bioguide; the FEC name match leaves out a Governor and a Mayor (`isFecElectableRole`). None
of them reaches a governor's row. The slug backfill fills an office's empty slug.

**The switch.** The pass writes only while `pipeline_state` `governors_apply` reads
exactly `{"enabled": true}`. With no row, any other value, or a read that fails, it is
dry: it asks, decides, and writes only its own `data_sync_log` row (pipeline
`governors`), which carries `metadata.dry_run: true` and the plan's counts.
`scripts/fix1551-governors-switch-on.sql` writes the row and `-off.sql` takes it out;
what an applied run wrote stays.

**Prod's is on since 2026-12-26 05:05Z** (cc-483, on Craig's go; claim 05:05:15Z to
05:05:21Z). The first applied run, claim 05:05:37Z to 05:05:51Z, wrote 56 offices and 56
governors, 0 failed, and a dry run after it planned nothing. From then the nightly's run
writes
([`docs/audits/2026-12-26-governors-prod-first-run.md`](audits/2026-12-26-governors-prod-first-run.md)).

**The arguments.**

- `--dry-run` holds whatever the switch says.
- `--plan <file>` writes the whole plan: every write with `before` and `after`, the
  checks, who is coming, and the same-person lists.
- `--as-of <day>` decides as if the run's day were that day. It is always dry.

**The two keys.** `data:governors` runs against `.env.local`. `data:governors:prod`
runs against prod under the supervised session's claim, as
`data:agency-leadership:prod` does; with `--dry-run` or `--as-of` it takes no claim.

**What a run asks of Wikidata:** four queries, about 8 seconds in all. One that
misses twice is asked again ten at a time. If no jurisdiction answers, the run fails
and nothing is decided; the nightly records it `failed` and its phase stays green.

**How to read a plan.** `counts` first: `governors` 56, `unread` 0, `held` 0, `offices_to_insert`
56 on the first run and 0 after, `rows.insert` / `change` / `end`. Then `rows`: `why` is
`new`, `changed`, or `ended:` with where the end came from. A second run over the same
answers plans nothing. In January 2027 a plan ends 20 governors and inserts 20, between
01-01 and 01-19.

### Which federal judges serve (federal-judges) (FIX-1566, cc-507)

`pipelines/federal-judges/` runs in the nightly's weekly block, right after
CourtListener's pass, and by hand as `pnpm --filter @civitics/data data:federal-judges`.
It covers the Supreme Court, the thirteen courts of appeals, and every judge
CourtListener has brought us. `rule.ts` says where a judge stands on a day, `plan.ts`
what to write, `source.ts` reads the file, `index.ts` runs.

**Where it is on.** The clone, since cc-507, and prod, since 01:14Z 2026-12-28 (cc-511): the weekly
run applies there too. The first run made 110 rows and changed 364, and the dry run after it planned
nothing. The names are in
[`docs/audits/2026-12-27-judges-and-councils-prod.md`](audits/2026-12-27-judges-and-councils-prod.md).

**The source is the Federal Judicial Center's** Biographical Directory of Article III
judges, a public government work: one file,
`https://www.fjc.gov/sites/default/files/history/judges.csv`, one line a judge with up to
six services, made new each night at about 06:05Z. Its page asks that published references
cite "History of the Federal Judiciary, http://www.fjc.gov, Federal Judicial Center,
Washington, DC". No key. Its robots.txt asks for 30 seconds between requests; a run makes
one. The columns on sex, race and birthplace are not read.

CourtListener names judges and often holds no end date. Its writer took a missing one as
serving, and on the clone 32 of 156 judges so marked had left, Souter, Stevens and O'Connor
among them ([`docs/audits/2026-12-27-federal-judges.md`](audits/2026-12-27-federal-judges.md)).

**The rule, by date.**

- A service is in force once its commission, or a recess appointment, has begun, until its
  termination. A judge with a death on the file serves nowhere. A date written in advance
  counts from its day.
- A judge with one in force serves. With a senior date on it they serve without the seat, and
  the title says Senior. A justice who has retired and is living has a senior date in the file
  too: the title would read "Senior Associate Justice". Anthony Kennedy and Stephen Breyer are
  the two, and neither has a row.
- The court is that of the latest commission in force. For a judge who has left, it is the
  court they left last, and `term_end` is that day.
- A court we keep no body for (every district court) gives the row no body, and its name in
  `metadata.court_name`.

**Whose row it is.** The Center's `nid` on the row (`source_ids.fjc_nid`) first. Else the
surname, court and commission day of one service. Else, for a row that day finds nobody for, the
same court, surname and first name with a commission within seven days (cc-508: CourtListener dates
Cory Wilson's a day late). Else CourtListener's own link, which its writer keeps as `source_ids.fjc_jid` (the Center's older id). One row to one judge, or no
match. A row of CourtListener's that matches nobody is never active; the plan's `unmatched`
says what is missing.

**What a run writes.** On a matched row: `fjc_nid`, `is_active`, `tier` (`elected` while they
serve, `former` after), `term_start`, `term_end`, the court's body and `role_title`: Chief
Justice, Associate Justice, Circuit Judge or District Judge, with "Senior " before it. Never
the name, and no other source's id or key. A judge in active service on one of the fourteen
courts with no row gets one, `metadata.source` `fjc_judges`. No row outside the judges' is
written, and none is deleted.

**What CourtListener's writer may still write.** On a row with an `fjc_nid`: names and ids. On
any other: its dates and court too, but never that a judge serves. It merges `source_ids` and
`metadata`, the incoming key winning, and writes only what differs.

**The switch.** The pass writes only while `pipeline_state` `federal_judges_apply` reads exactly
`{"enabled": true}`. With no row, any other value, or a read that fails, it is dry: it reads,
decides, and writes only its own `data_sync_log` row (pipeline `federal_judges`), with
`metadata.dry_run: true`. `scripts/federal-judges-switch-on.sql` writes the row and `-off.sql`
takes it out.

**When a run refuses.** A file of fewer than 3,500 judges, or of fewer than 7 justices in active
service, is not whole: the run fails, writes nothing, and turns the nightly's phase red. So does
a column gone from the file. A site that does not answer (it was silent for ten minutes on
2026-12-27) is asked once more after 30 seconds, then recorded `failed`, and the phase stays green.

**The arguments.** `--dry-run` holds whatever the switch says. `--plan <file>` writes the whole
plan. `--file <judges.csv>` reads a kept copy and asks the site for nothing; fetch it with
`curl -R`, which keeps the file's own date. `data:federal-judges:prod` runs against prod under
the supervised session's claim; with `--dry-run` it takes none.

**How to read a plan.** `source`: the file's own date (`dated`) and its newest entry. `counts`
first, then:

| key | what it holds |
|---|---|
| `courts` | each court's seats by law, how many read active before, how many are in active service, how many senior |
| `stops` | who stops reading active, with the end and the Center's reason |
| `made` | who gets a row |
| `unmatched` | CourtListener rows that match nobody, what is missing, and the Center's judges of that name (`near`) |
| `same_name` | any other row under a made judge's name: for the person linker's reader, not joined |
| `nid_gone`, `duplicates` | rows whose `fjc_nid` the file no longer has, and second rows of one: left as they are |
| `link_differs` | matched rows whose CourtListener link names another judge |
| `rows` | every write, with `before` and `after` |

A second run over the same file plans nothing.

**On prod, in this order,** from the primary's `packages/data`:

1. `pnpm run session:wait-for-gate:prod --expected-minutes 5 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "CourtListener judges" --then "pnpm run data:courts:judges:prod"`:
   CourtListener's judges alone, for the links, and no opinions. Its log row (pipeline
   `courtlistener_judges`) reads `metadata.judges.linked_to_fjc` over 0 and `cut_short` null.
   Without the links Priscilla Owen's row matches nobody, and Priscilla Richman gets a second one.
   The weekly run brings them too, on the nightly dispatched Saturday 21:00Z and no other night.
2. `pnpm run data:federal-judges:prod -- --dry-run --plan <plan-dry.json>`, and read it.
3. `scripts/federal-judges-switch-on.sql`, by the gated line in its header.
4. `pnpm run session:wait-for-gate:prod --expected-minutes 5 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "federal judges" --then "pnpm run data:federal-judges:prod -- --plan <plan-applied.json>"`
5. Step 2 again: it plans nothing.

**The way back.** `scripts/federal-judges-switch-off.sql` first, or the next weekly run writes it
all again. Then `pnpm run data:federal-judges:prod -- --undo <plan-applied.json>`: each changed row
gets its `before` where it still reads what the run wrote, a row written since is left and named,
and a made row stays, not active. With `--dry-run` it counts and writes nothing. On the clone it put
back all 357 changed rows exactly. Prod's applied plan is
`../../docs/audits/2026-12-27-federal-judges-prod-plan.json`. Read dry on 2026-12-28, it would put back
all 474.

### Who serves in a state legislature (state-legislators) (FIX-1590, cc-520)

`pipelines/openstates-bulk/membership.ts` runs in the nightly right after the bulk import of the state
legislators, on the files that import has just fetched, and by hand as
`pnpm --filter @civitics/data data:state-legislators`. `membership-plan.ts` says what to write.

**Where it is on.** The clone, since cc-520. On prod it is dry: the switch is absent. Read on 2026-12-29,
prod showed 8,146 legislators as serving, and 697 of them were not on their state's list
([`docs/audits/2026-12-29-state-legislators-lists.md`](audits/2026-12-29-state-legislators-lists.md)).

**The rule.** The state's list decides who serves: `data.openstates.org/people/current/<state>.csv`, by the
OpenStates id and never by name.

| the row | what a run writes |
|---|---|
| its id is not on its state's list | not active, `former`, and `metadata.left_list`: the day of the run that found it, `YYYY-MM-DD`, never moved by a later run. No `term_end`: the day they left is not known |
| it holds `left_list` and the list names it again | active, `elected`, and the key goes |
| it has no OpenStates id | never read |
| it also holds a member of Congress's, a federal judge's or a council member's key | nothing: that pass decides it. The run names it |

A person the source gave a new id is one row that left and one that came. Nothing merges them.

**When nothing is decided.** A chamber whose list names fewer than nine tenths of its seats
(`legislature-shapes.ts`) is left as it is, whoever left or came back, and the log row names it under
`under_floor`. So is a state whose file was not fetched whole or not parsed, under `not_read`: the nightly
records the pass `failed` and stays green. A file that ends before the length its answer states counts as
not fetched, for the import too. A failed read or write of ours turns the phase red.

**The import and the weekly API run never make a marked row active** (`openstates/writer.ts`): only this pass
does. So with the switch off, a marked row stays marked even if its person is back on the list.

**The lists run behind.** After November's elections a list changed 8 to 22 days after the members took their
seats, most of them state by state in the order of the alphabet. Until a list changes we show whom it names.

**The switch.** The pass writes only while `pipeline_state` `state_legislators_apply` reads exactly
`{"enabled": true}`. Otherwise it is dry and writes only its own `data_sync_log` row (pipeline
`state_legislators`), with `metadata.dry_run: true`. `scripts/state-legislators-switch-on.sql` writes the row
and `-off.sql` takes it out.

**The arguments.** `--dry-run` holds whatever the switch says. `--plan <file>` writes the whole plan, each
row with its `before`. `--feed <folder>` reads kept files (`mi.csv`) and asks for nothing; without it a run by
hand makes one request a state, about ten seconds in all. `data:state-legislators:prod` runs against prod
under the supervised session's claim; with `--dry-run` it takes none. A second run over the same lists plans
nothing.

**On prod, in this order,** from the primary's `packages/data`:

1. `pnpm run data:state-legislators:prod -- --dry-run --plan <plan-dry.json>`. Read each chamber's count
   against the audit's table, and `under_floor` and `not_read`. Over 2,000 to mark means a short file got
   past the floor: stop.
2. Craig's go, on those counts.
3. `scripts/state-legislators-switch-on.sql`, by the gated line in its header.
4. `pnpm run session:wait-for-gate:prod --expected-minutes 5 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "state legislators" --then "pnpm run data:state-legislators:prod -- --plan <plan-applied.json>"`.
   `failed: 0`. Commit the plan beside the audit: it is what `--undo` reads.
5. Step 1 again: it plans nothing.

An official's page, a district's and the directory follow within five minutes. The chambers' own pages, the
search and the sitemap follow at the next 06:03Z daily.

**The way back.** `scripts/state-legislators-switch-off.sql` first, or the next nightly writes it all again.
Then `pnpm run data:state-legislators:prod -- --undo <plan-applied.json>`: each row gets its `before` where it
still reads what the run wrote, and one written since is left and named by id. The nightly keeps no plan
file, so a row it marked later is not in that one: its `left_list` is a later day. On the clone the undo put
back all 690 rows exactly.

### Who sits on a city's council (council-membership) (FIX-1571, FIX-1574, FIX-1578, cc-508, cc-514)

`pipelines/legistar/council-membership.ts` runs in the nightly's weekly block, right after the
federal judges' pass, inside the full Legistar ingest, and by hand as
`pnpm --filter @civitics/data data:council-membership`. It covers Seattle, San Francisco and
Austin. `metros.ts` holds what each clerk calls a member, `council-rule.ts` says who is one,
`council-plan.ts` what to write.

**Where it is on.** The clone, since cc-508, and prod, since 01:17Z 2026-12-28 (cc-511): the weekly
run applies there too. The first run made one row and changed 1,646, and the dry run after it planned
nothing. The names are in
[`docs/audits/2026-12-27-judges-and-councils-prod.md`](audits/2026-12-27-judges-and-councils-prod.md).
cc-514's run, at 03:24Z 2026-12-28, took the end date off eleven San Francisco supervisors and gave
them `metadata.record_ends`; the dry run after it planned nothing.

**The source is each council's own office records** in Legistar
(`webapi.legistar.com/v1/<client>/OfficeRecords`), one request a city, no key. The feed's list of
persons is not one of members: it holds everyone the clerk ever named, and the old writer gave each
of them the title Council Member. On the clone 1,546 of 1,647 such rows were of people who never sat
on the council ([`docs/audits/2026-12-27-council-membership.md`](audits/2026-12-27-council-membership.md)).

**The rule.**

- **A member** has an office record on the council itself, under a title in the city's table. Any
  other title makes nobody a member, and the run prints it with the person's number. A name with a
  digit in it ("District 8") is a seat, not a person.
- **The council's other sittings** (Austin's work sessions, Seattle's Council Briefing) speak for a
  person the council's own records leave out: ten in Austin, two of them in office, and one in
  Seattle. Their dates are the clerk's entries, so such a member has no dates.
- **Who serves** has a record in force on the day, its last day included, on a feed that is alive:
  the newest start that has come is within 30 months. On a feed that has stopped nobody serves.
  San Francisco's stopped in 2018.
- **A feed that has stopped ends nobody by a date later than its own last day** (FIX-1578): the clerk
  wrote those ends ahead. The last day is the newest one on which any of the city's office records,
  on any body, was changed (`OfficeRecordLastModifiedUtc`; San Francisco's is 2018-11-16), else the
  newest start that has come. A member whose last record on the council ends after it, or has no end,
  was on the council when the record ends. One whose record ended on that day or before it left then.
  On a feed that is alive every date stands as it is.
- **The title shown** is the table's, from the record in force or else the last. Seattle's clerk
  titles one council member "Mayor", and the table corrects it. Never store a bare "President": the
  FEC matcher reads that as the White House.

**What a run writes.**

| who | the row |
|---|---|
| serves | active, `elected`, `term_start` of the record in force, no `term_end`, the title, the name without a title in front. Made if there is none |
| left | not active, `former`, the first and the last day of their records. None is made |
| was on the council when a stopped feed's record ends | not active, `former`, no `term_end`, and `metadata.record_ends`: the feed's last day, `YYYY-MM-DD`. The key is on no other row, and comes off on the first run that finds the council alive again. None is made |
| everybody else in the feed, and a member whose first record has not begun | `metadata.council_member: false`, no body, not active, tier `elected`, which no list and no sitemap holds. None is made |
| a row with another office's key (a FEC id is none) | nothing; the run names it |

`officials/[id]` and its share image answer a marked row as a missing one
(`apps/civitics/src/lib/council-member.ts`). A missing official's page has status 200, because the
page streams, with "noindex" and the not-found page in it. No row is deleted, and the mark comes off
the day a record on the council begins.

**The switch.** The pass writes only while `pipeline_state` `council_membership_apply` reads exactly
`{"enabled": true}`. Otherwise it is dry and writes only its own `data_sync_log` row (pipeline
`council_membership`), with `metadata.dry_run: true`. `scripts/council-membership-switch-on.sql`
writes the row and `-off.sql` takes it out. The full ingest asks the same switch.

**When a city decides nothing.** It did not answer (asked once more after 30 seconds); it has fewer
members than seats, so the answer is not whole; or its feed is alive and half its seats or fewer have
a record in force. The last is a change of term the clerk has not entered: read as it stood on
2026-12-27, Austin's feed has 5 of 11 in force from 2027-01-07, without the mayor. That city's rows
stay as they are, the others go on, the log row names it under `metadata.undecided`, and the nightly
stays green. A failed read or write of ours turns the phase red.

**The arguments.** `--dry-run` holds whatever the switch says. `--plan <file>` writes the whole plan,
which holds no name of anyone who is not a member. `--metro <client>` takes one city.
`--feed <folder>` reads kept answers (`seattle.json`, `sfgov.json`, `austintexas.json`) and asks
Legistar for nothing. `data:council-membership:prod` runs against prod under the supervised
session's claim; with `--dry-run` it takes none. A second run over the same answers plans nothing.

**On prod, in this order,** from the primary's `packages/data`, after the judges':

1. `pnpm run data:council-membership:prod -- --dry-run --plan <plan-dry.json>`, and read `serving`,
   `starts`, `stops` and `other_office` for each city.
2. `scripts/council-membership-switch-on.sql`, by the gated line in its header.
3. `pnpm run session:wait-for-gate:prod --expected-minutes 5 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "city councils" --then "pnpm run data:council-membership:prod -- --plan <plan-applied.json>"`
4. Step 1 again: it plans nothing.

An official's page follows within five minutes. The councils' own pages, the search and the sitemap
follow at the next 06:03Z daily.

**The way back.** `scripts/council-membership-switch-off.sql` first, or the next weekly run writes it
all again. Then `pnpm run data:council-membership:prod -- --undo <plan-applied.json>`: each row gets
its `before` where it still reads what the run wrote, one written since is left and named by id, and
a made row stays, not active. On the clone it put back all 1,646 changed rows exactly. Prod's applied
plan is `../../docs/audits/2026-12-27-council-membership-prod-plan.json`. Read dry on 2026-12-28, it
would put back all 1,647; since cc-514 that holds only once cc-514's own run is undone. Its plan is
`../../docs/audits/2026-12-28-council-membership-prod-plan.json`, eleven rows.

Undo the newest run first. A row a later run has changed no longer reads what the older plan wrote,
so the older undo leaves it and names it.

**Not solved here.** Who sits on San Francisco's board today (FIX-1585): five sources are read, and one
is recommended, in
[`docs/audits/2026-12-28-san-francisco-board-sources.md`](audits/2026-12-28-san-francisco-board-sources.md).
And the graph's path finder can still name a marked row (FIX-1580); cc-512 took the name out of every
other reader (FIX-1579).

### The cities' bills, meetings and votes (legistar-bills) (FIX-1587, cc-518)

`pipelines/legistar/bills.ts` runs in the nightly's weekly block, right after the councils' pass,
which says who the votes can name. By hand it is `pnpm --filter @civitics/data data:legistar-bills`,
and the full Legistar ingest (`data:legistar`) runs it as its second half. It covers Seattle and
Austin. What a week costs and sets off, read on the clone:
[`docs/audits/2026-12-28-legistar-bills-timed.md`](audits/2026-12-28-legistar-bills-timed.md).

**Where it is.** On prod since 2027-01-02: the switch went on at 01:48Z on Craig's go, every stored bill of the
three cities reads as its clerk says since 01:53Z, and both cities are caught up since 02:04Z (cc-522). That
brought in 1,940 bills, 313 meetings, 5,715 agenda items and 3,767 of Seattle's council votes:
[`docs/audits/2027-01-02-legistar-bills-prod.md`](audits/2027-01-02-legistar-bills-prod.md). The weekly run
writes from then on.

**What it asks**, one request at a time: the bodies; every matter changed since the city's cursor,
less 14 days; every meeting from that day on, those ahead among them; each meeting's items
(`Events/<id>/EventItems`: the feed refuses `EventItems?$filter=…` with a 403); and, for the council's
own meetings, the votes of each item the clerk marked passed or failed. The item flag
`EventItemRollCallFlag` is the attendance call, not a vote. **Austin's feed holds no vote.**

**A committee's votes are not taken.** They recommend, and our pages head every city roll "Votes on
passage or confirmation": `public.vote_roll_class` classes federal rolls alone. To take them, class
them first.

**What it writes:** `governing_bodies` (a new body only), `proposals` with `bill_details`, `meetings`,
`agenda_items`, `votes`, and an `external_source_refs` row for each but the votes. Never `officials`.
A row is written when it is new or a column differs, so a second run over the same answers writes
nothing. The city's numbers are its own, so a vote's `roll_call_id` is `legistar-<client>-<item>`;
`voted_at` is the meeting's day; `chamber` is `council`. A meeting's hour is the city's own clock
(`metros.ts`), whatever zone the machine is in. A clerk's temporary number (`TMP-11618`) gives way to
the bill's own when it gets one.

**What a bill's status is (FIX-1588, cc-521).** The clerk's own word is on the row, as the feed has it:
`metadata.legistar_status`. `proposals.status` is what that word says, by `matterStatusToProposalStatus`
(`mappers.ts`), and `bill-states.test.ts` holds each of the 41 words the three clerks use with its
answer, and the 24 more on the clerks' own lists that no bill carries
(`webapi.legistar.com/v1/<client>/MatterStatuses`, which refuses `curl` and answers node):

| the clerk writes | `status` |
|---|---|
| Passed, Passed at Full Council, Approved, Adopted, Confirmed | `enacted` |
| Failed, Rejected, Did Not Pass, Disapproved, Killed | `failed` |
| Withdrawn | `withdrawn` |
| Tabled (on Austin's list, on no bill) | `tabled` |
| Vetoed, but not "Vetoed - Line Item" | `vetoed` |
| In Committee, Heard in Committee, Not heard in Committee, Held, Referred | `in_committee` |
| any other word | `introduced` |

The clerk's no is read before any yes, and a yes is a whole word. **Under "any other" are words that do
not say what became of the bill:** Filed, Retired, Rescinded, Granted, and Austin's "Agenda
Ready", which 21,180 of its 21,194 bills carry, those of 2017 among them. The counts are in
[`docs/audits/2026-12-29-legistar-bill-states.md`](audits/2026-12-29-legistar-bill-states.md). A word a
clerk has begun to use shows up here:

```sql
SELECT metadata->>'legistar_client', metadata->>'legistar_status', status, count(*)
  FROM proposals WHERE metadata ? 'legistar_status' GROUP BY 1, 2, 3 ORDER BY 1, 4 DESC;
```

**San Francisco's "Killed" reads `failed` since 2027-01-02** (FIX-1602, cc-542, Craig's ruling): 1,445 bills,
all of 2020 or before. The clone's are re-read. **Prod's still say `introduced` and wait for cc-540's re-read,**
`--states --metro sfgov`, which plans those 1,445 and nothing else.

**What a page prints (FIX-1600, cc-542).** The clerk's own word, as written, wherever a city's bill shows its
state: its page, its card, its share image, its council's page, and an initiative's linked legislation. The
colour is our status's. The search box, the explorer, and every filter and count read our status. The words are
in one place, `apps/civitics/src/lib/proposal-detail/status.ts`.

**Reading every bill's state again: `--states`.** The weekly pass reads the bills a clerk has touched.
When the table above changes, the rest are read by hand:
`pnpm --filter @civitics/data data:legistar-bills -- --states [--metro <client>] [--dry-run]`
(`bill-states.ts`). It asks each city for its matters' numbers and states and for nothing else, writes
`status` and `legistar_status` where either differs, and moves no cursor. San Francisco is read too. It
is dry while the pass's switch is off, logs as `legistar_bill_states`, and is bound to 10 minutes and
300 requests a city. The feed is read whole before the first write; a run that was cut is run again,
and writes what is left.

**A matter that calls itself a test is not brought in:** its title begins "Test item", "Test file",
"This is a test item", "This is also a test item" or "Granicus test" (`isTestMatter`). Nothing else in
the feed marks one. Those stored before 2026-12-29 stay.

**Votes left out,** each kind counted in the log: by a person with no `officials` row; by a row marked
`council_member: false`; on a bill whose number another bill of that year has, which has no
`bill_details`; and in a word we do not know.

**The switch.** The weekly run writes only while `pipeline_state` `legistar_bills_apply` reads exactly
`{"enabled": true}`. Otherwise it is dry: it asks the feed, prints what it would write, moves no
cursor, and writes only its `data_sync_log` row (pipeline `legistar_bills`), with
`metadata.dry_run: true`. `scripts/legistar-bills-switch-on.sql` and `-off.sql` set it. `data:legistar`
does not ask the switch. While it is off the cursor stands still, so each week's dry run asks again for everything
since the cursor: about 800 requests and 6 minutes for the eight months to December 2026.

**The bound.** A city has 15 minutes and 1,500 requests (`BUDGET`). `--max-minutes` and `--max-requests` set others by hand. At either the run
ends, and the cursor (`pipeline_state` `legistar_<client>_last_run`) goes to the day of the meeting it
was at: everything before that day is written, and the next run goes on from there. A request that is
refused waits 30 s and is asked once more. A meeting that is refused twice is passed over and named;
the next two weekly runs ask again. Three refusals in a row end the city's run. A row of ours that
could not be written holds the cursor where it was.

**One city's failure leaves the other alone.** In the nightly a feed that refuses is recorded `failed`
and does not turn the phase red; a row that was not written does.

**San Francisco is not in it.** A city whose newest bill is over 30 months old (`ALIVE_MONTHS`, the
councils' own test) is a feed that has stopped. San Francisco's newest is of 2020-09-17, and its feed
answers every request for meetings with a 400, for a setting the city has not made. It comes back in by
itself on the first weekly run that finds a newer bill.

**On prod, in this order,** from the primary's `packages/data`. It is how cc-522 did it, for when the switch has
been off. **One city a command, in the foreground:** each then ends inside the Bash tool's 10 minutes.

1. `pnpm run data:legistar-bills:prod -- --dry-run --metro austintexas`, then `--metro seattle`. Read each city's
   counts, the votes left out, and where the cursor would go. No `✗` and no `STOPPED` line. From an April cursor
   Austin takes 1 minute and Seattle 5. Then step 4's dry run.
2. **The question to Craig,** with those counts. **If the go comes more than 30 minutes after the question,** make
   the dry runs again first, and write only if no count moved by more than a fiftieth; else say what moved and
   ask once more.
3. `scripts/legistar-bills-switch-on.sql`, by the gated line in its header.
4. **The states, before the catch-up** (FIX-1588), so no bill the council adopted stands beside its vote as
   "Introduced". Dry, all three cities: `pnpm run data:legistar-bills:prod -- --states --dry-run`.
   The words and what they change should read as the audit's table, less the bills since April. Then one
   city a command, each under the gate, `seattle`, `austintexas`, `sfgov`:
   `pnpm run session:wait-for-gate:prod --expected-minutes 5 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "city bill states" --then "pnpm run data:legistar-bills:prod -- --states --metro seattle"`
   Read the disk between two cities, by `data:box-health:series -- --hours 1`: a row that has no word yet is
   rewritten, about 12 to 15 KB of WAL each, near 1 GB when it is all of them. That was so once; on prod it kept
   the disk at most 18.5 % busy, and autovacuum took `proposals` by itself 38 s after the last city. Then the dry
   run again: it plans nothing.
5. **The catch-up, a city a command.** Austin whole:
   `pnpm run session:wait-for-gate:prod --expected-minutes 6 --census stop --poll-seconds 60 --max-wait-minutes 4 --reason "city bills" --then "pnpm run data:legistar-bills:prod -- --metro austintexas"`
   Seattle the same way in sittings, `--metro seattle --max-minutes 5`, until its dry run plans almost nothing. A
   sitting that reaches its minutes prints `STOPPED`, ends cleanly and leaves the cursor at the day it was at; the
   next goes on from there. Eight months took two.
6. Step 1 again: `would make` and `would change` near 0 for both cities.

The vote arm takes a vote once it is an hour old. The cities' and the councils' pages, the search and the
vote counts follow at the next 06:03Z daily.

**The way back.** `scripts/legistar-bills-switch-off.sql` stops the weekly run. There is no undo: the
bills, meetings and votes a run brought in stay, and so does the cursor. The states a re-read wrote stay
too; to change what a word says, change the table and run `--states` again.

### LittleSis's repair (littlesis-ties) (FIX-1469, cc-549)

LittleSis's import tied a person to an official by the surname and three letters of the first name.
Prod held 41,475 such ties on 2027-01-02, and an id bears out about 600 of them. New ties are by id since
cc-548. The repair lets the stored ones go, and the import makes again those an id bears out.

**Where it is on.** The clone, since 2027-01-02. On prod the release has not run and the switch is absent.

**The switch.** `pipeline_state.littlesis_ids_apply`, exactly `{"enabled": true}`. With it on, the import moves
a person off a `financial_entities` row when an id names an official, and ties no person to any row by the
name: a person gets the row an earlier run made of them, else a new one
(`packages/data/src/pipelines/littlesis/README.md` §The ids switch). The release turns it on.
`scripts/littlesis-ids-switch-on.sql` and `-off.sql` are for afterwards.

**What the release does** (`pipelines/littlesis/release.ts`), in one REPEATABLE READ transaction:

1. Writes every row it will delete or change to `~/civitics-undo/littlesis/<host>.<instant>.undo.gz`, on the
   disk before the first write. The file is the way back: keep it.
2. Deletes the LittleSis ties to an official without `metadata.by`, and every LittleSis relationship on an official.
3. Empties `officials.primary_source` and its two fellows where LittleSis was the source and no tie is left, then
   lets `refresh_primary_source_for_entities` name what is there. No refresh clears the column by itself.
4. Takes `littlesis_state` out, so the next import cannot skip, and turns the switch on.

It refuses, and writes nothing, outside 35,000 to 45,000 ties, and when it finds the switch there with any value.
It reads itself back before the commit, and vacuums the four tables after it.

**On prod, in this order,** from the primary's `packages/data`. Class B.

1. `pnpm run data:remediate:littlesis-ties:prod`: dry. About 41,500 ties, 76,000 relationships and 7,200 officials.
   It takes the session's claim for the few seconds it reads.
2. Craig's go, on those counts.
3. `pnpm run session:wait-for-gate:prod --expected-minutes 5 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "LittleSis ties release" --then "pnpm run data:remediate:littlesis-ties:prod -- --apply"`.
   On the clone: 2 s to read, 1 s for the file, 1 to 3 s for the release, 4 s for the vacuums. Note the file's name.
4. Wait for the import: the nightly's weekly block, dispatched Saturdays at 21:00Z. Nothing has to be run.
5. The reads below. Until they hold, FIX-1471 waits.

**When to run it.** On a Saturday before 21:00Z, after the crawl's last pass before that hour (they come
about every six hours: on 2027-01-01 at 12:43Z and 18:47Z). Then `rebuild_entity_connections_external` rewrites LittleSis's edges once, after the import.
On any other day it does so twice, once for the release and once for the import. It took 1,224 s on 12-13 and
1,282 s on 12-20, and two walls at 1,350 s running are FIX-1412's line.

**What follows by itself.** An official's page names its new source within five minutes. The search index carries the
source from the next 06:00Z daily. LittleSis's edges on officials stay withheld throughout, and the old ones go
when the external arm next runs.

**What to read after the import.**

- The run's `data_sync_log` row, `pipeline = 'littlesis'`: `complete`, `rows_failed` 0, and in `metadata` `ids_apply` true,
  `ids_moved`, `new_rows` and `own_rows`: 528, 32,384 and 36 on the clone.
- `SELECT (SELECT count(*) FROM public.external_source_refs WHERE source = 'littlesis' AND entity_type = 'official') AS ties, (SELECT count(*) FROM public.external_source_refs WHERE source = 'littlesis' AND entity_type = 'official' AND NOT (metadata ? 'by')) AS without_by, (SELECT count(*) FROM public.officials WHERE primary_source = 'littlesis') AS source_littlesis`.
  The clone reads 1,220, 0 and 483. The 483 are officials an id ties and no other source row names (FIX-1607).
- `WITH e AS (SELECT DISTINCT from_type, from_id, to_type, to_id, connection_type FROM public.external_relationships WHERE source = 'littlesis' AND (from_type = 'official' OR to_type = 'official')) SELECT count(*) AS edges, (SELECT count(*) FROM (SELECT from_id FROM e WHERE from_type = 'official' UNION SELECT to_id FROM e WHERE to_type = 'official') o) AS officials FROM e`.
  The clone reads 12,302 on 1,085. Under 950 or over 1,250 officials, find out why before FIX-1471.
- The external arm's wall, from `data_sync_log`'s `entity_connections_rebuild` rows. A unit of 3 s is a pass that found
  nothing to do: read the ones with `rows` over 0.

**The next imports make rows too, and that is not a fault.** Each import ties what is one relationship away from
something already tied. On the clone the first made 32,384 rows, the second 2,030, and the ones after would make
169, 36, 38, 10, 4 and none. No person gets two rows from that, and no tie moves. It was so before the repair.

**The way back.** `pnpm run data:restore:littlesis-ties:prod -- <file.undo.gz>` is dry and says how the kept rows stand.
The same with `--apply`, behind step 3's gate, puts them back and turns the switch off.

- **Before the next import it is exact,** `officials.updated_at` aside. Compared on the clone by a hash of every column.
- **After one, every kept row still ends as it was:** the 41,007 ties, the 75,226 relationships, the officials' source and the
  fingerprint. What the import wrote under other keys stays. On the clone, after two imports: 528 people an id
  moved off a `financial_entities` row and 33 it newly tied stay on their official, with 6,000 relationships; 4,739
  more people and organizations that had no tie keep the one they got; and some 30,000 individuals' rows are left
  with no tie.

**The order with FIX-1471.** The release, the import, the external arm, the reads, and only then the two steps that
show the edges again (§Data facts worth not rediscovering). Deleting the rows nothing points at comes after the
external arm, if Craig wants it: an old row goes free only when its person has moved.

**What it leaves.** The ties of donors, which are Craig's question, and `financial_entities.primary_source`: a row
whose person moved to an official still reads `littlesis`. And a relationship LittleSis no longer lists stays on the
row it was stored on.

### State campaign money, Illinois (state-campaign) (FIX-1563, cc-517, cc-523, cc-524)

What our Illinois legislators and the governor raised for state office, by two-year cycle, and who
gave it. The code is `packages/data/src/pipelines/state-campaign/`: `rules.ts` says what a line means,
`reviewed.ts` holds the committees a person has decided, `files.ts` fetches and reads, `plan.ts` adds
up, `store.ts` compares and writes, `index.ts` runs. By hand: `pnpm --filter @civitics/data data:state-campaign:il`.

**Where it is.** On prod since 2027-01-01 04:44Z, from the files of 2026-12-31: 1,103 rows of totals for 180
officials, and 90,682 donor rows, 14.0 MB together. The two tables are
`supabase/migrations/20270101001000_fix1563_state_campaign_money.sql`, and the switch is on. No page reads
them. Two of the 180 have left, Harry Benton (House 97) and Dale Fowler (Senate 59): prod lists them as
serving until the pass in §Who serves in a state legislature is switched on, and the first run after that
takes their rows away. The clone holds the files of 2026-12-30 for the 178 who serve.

**32 donor rows on prod have a name with a control character in it, since 2027-01-01 05:09Z, and the next run
puts them right. It has not happened yet.** They are the names with a curly quote or a dash ("Casey’s General
Store"). The load by hand on Node 24 had them right. The workflow's run over the same files wrote those 32 again,
because Node 20.20.2's `TextDecoder` answers `windows-1252` bytes 0x80 to 0x9F with control characters. No
amount, rank, count or total differs. **The decoding is fixed since `9ce480ac`** (FIX-1599, cc-541): `decode1252`
in `files.ts` has its own table of those 32 bytes, so the answer is the same on every Node, and a test that CI
runs on Node 20 holds each of them. The workflow may run again; starting it is Craig's.

**The source** is seven of the files at
[elections.il.gov/campaigndisclosuredatafiles](https://elections.il.gov/campaigndisclosuredatafiles/),
1.3 GB, made new each morning at about 14:10Z. No key and no fee. **They hold donors' home addresses.**
The code steps over address, occupation and employer cells by offset and never makes a string of one.
The files stay in the temp folder they went to: never commit one, cut a fixture from one, or upload one.
When you are done with them, `--remove` takes them away (below).

By statute ([10 ILCS 5/9-17](https://www.ilga.gov/documents/legislation/ilcs/documents/001000050K9-17.htm))
nobody may sell or use what is copied from the reports to solicit contributions or for business
solicitation. The sentence for a page is `ILLINOIS_MONEY_USE_LINE` in
`apps/civitics/src/lib/state-office-money.ts`, with the source's line beside it.

**The two tables.** Nothing goes into `financial_relationships`, `financial_entities` or
`entity_connections`, so no rollup, crawl, tag or graph sees this money.

- `state_campaign_totals`: one row an official, state and cycle.
- `state_campaign_donors`: that pair's first 100 named donors, by dollars.

What each column holds is in its COMMENT. Three things to know before printing one:

- **The parts and the total are the standing reports'.** Gifts reported ahead of the next report
  (Illinois's A-1, for $1,000 or more) are in `notices_cents` and `notices_in_kind_cents` instead.
- **`own_gifts_cents`, `own_loans_cents`, `named_donors` and the donor list count those notices too.** So a
  share such as "his own money" is over `state_total_cents + notices_cents`.
- **In-kind is in no total.** The state keeps it apart, and so do the columns.

**The rules.** They are [cc-495's audit](audits/2026-12-26-state-campaign-money.md)'s.
`scripts/read-il-campaign-money.mjs` still gives the same figures, and a test runs both over the same cases.

- **Counted:** every receipt the state has not marked `Archived`. It marks a row when a later filing
  replaces it, so an A-1 goes once the quarterly report carries it.
- **Cycle:** 2025 and 2026 are 2026, by the receipt's date, or by a report's last day.
- **Whose committee:** office, district and party must match the state's candidate record, with an
  election for that seat: its last winner, or someone on its next ballot. Then the name must agree.
  Never the name alone. A committee tied to two names, or matched to two of our officials, is nobody's.
- **A reviewed committee** is one a person has said is an official's own where that rule stops at the name.
  `reviewed.ts` has seven, all decided by Craig on 2026-12-28, keyed by the OpenStates id because
  `officials.id` differs between the clone and prod. A row replaces the name check and nothing else: the
  state's record on that committee must still name the office, district and party, with an election for the
  seat, and the official has that committee alone. A row that no longer fits is not taken, and the run prints
  `reviewed, not taken` with the state's record. To add one, add a row with who decided it and when.
- **A donor is a name.** Two people of one name who gave to one official in one cycle are one row. The
  spelling shown is the newest gift's.
- **Its kind:** `candidate`, a person whose name reads as the official's; `person`, filed with a first name;
  `committee`, when most of its dollars were filed as transfers in; `organization`, the rest.
- **The candidate's own money** is what a person of the official's name gave or lent to the official's own
  committee. Nicknames count. A donor filed "Sr.", "Jr.", "II", "III" or "IV" is another person, unless the
  official's own name has the same: our name for them, or else the state's candidate record, because ours
  mostly leave it out (Elgie Sims is "Sims, Jr" there). A donor filed with none is the official. Four donors
  filed "Sr." are people by this rule (for Sims, Coffey, Harris and McClure), $7,000 together.
- **`itemized_agrees`** is false where our sum of the itemized rows is not the state's. The row is kept.

**What the seven were decided on** is in
[`docs/audits/2026-12-28-il-campaign-money-not-loaded.md`](audits/2026-12-28-il-campaign-money-not-loaded.md).
Every run prints the officials it has no committee for, with why.

**The switch.** A run writes only while `pipeline_state` `state_campaign_il_apply` reads exactly
`{"enabled": true}`. Otherwise it is dry: it prints the plan and writes nothing, no `data_sync_log` row
either. `scripts/state-campaign-il-switch-on.sql` writes the row and `-off.sql` takes it out.

**What an applied run writes.** One transaction makes Illinois's rows in the two tables equal the plan,
reads them back, and rolls back if they differ. A row that is the same already is not touched, so a second
run over the same files writes nothing. It vacuums both tables after, and leaves one `data_sync_log` row
(pipeline `state_campaign_il`).

**When a run refuses,** it writes nothing and exits 1:

- a file whose columns have changed, a folder whose fetch has not finished, or seven files of two days
  (fetched across a morning's remake);
- a donor's or a committee's name to store that holds a control character (U+0000 to U+001F, U+007F to U+009F):
  bytes read wrong. It says how many, and prints the first three with their officials as `misread:`. A dry run
  refuses too. If the byte shown is `\x81`, `\x8D`, `\x8F`, `\x90` or `\x9D`, the state's own file holds a byte
  Windows-1252 has no character for;
- under 6,000,000 receipts, or more than one in a thousand without the cells they should have;
- under 160 officials with a committee, of Illinois's 178 seats, or under nine in ten of the totals since 2012
  equal to the state's.

**January.** The rule reads from the day which elections seat an office. The legislature turns over on the
second Wednesday of January (2027-01-13) and the governor on the second Monday. From that day the winners of
2026 hold the seats, and only 145 of today's 178 rows match by the rule, with at most the seven reviewed
beside them, so the run refuses and last month's rows stay
until `data:states` has brought the new members, whom the state's list may name weeks late. A legislator who
has left reads active until the pass in §Who serves in a state legislature is switched on. This run stores
nothing for them, because they match no seat, and their earlier rows go.

**The arguments.** `--dir <folder>` reads files already fetched; their day comes from the `.headers` file
beside each, as this run and `curl -D` write them, or from `--file-date YYYY-MM-DD`. `--dry-run` holds
whatever the switch says. `--plan <file>` writes the counts, the unmatched and every totals row, and no donor.
`data:state-campaign:il:prod` runs against prod under the supervised session's claim; with `--dry-run` it
takes none. `:ci` is the workflow's: it gives way to a held session just before its write, with a `skipped` row.

**The fetch, in sittings.** `--fetch <minutes>` fetches and does nothing else, and opens no database. At its
bound it stops, prints the folder, each file's bytes of its whole and what is left, and exits 0. Give it that
folder with `--dir` and it goes on from the bytes there; it asks for no whole file again. A file the state has
remade since starts again, and if that makes two days it says so: remove the folder and start over. It will not
fetch into a folder that holds anything else. The state remakes the files at about 14:10Z, so start after that.

**The removal.** `--remove --dir <folder>` deletes the seven files and their `.headers`, then the folder. It
refuses a folder that holds anything else, and does nothing there.

**What a runner needs.** 1.3 GB of disk, about 800 MB of memory (560 here), and under a minute of work. The rest is the
state's server: about 25 minutes. The fetch asks for six pieces at once, because the site's speed is not one
thing: on 2026-12-28 it gave a client 0.8 MB a second over one connection or four, on 2026-12-30 it gave
0.15 to each connection and 0.95 to six, and on 2026-12-31 it gave six 0.91.

**The order for prod.** Steps 1 to 4 are done (cc-524, 2027-01-01). Steps 2 and 4 are also how to load a newer
day's files by hand.

1. Done, pushed 04:19:41Z: the held file became a migration, and its revert went to
   `scripts/fix1563-revert-state-campaign-money.sql`.
2. Done, 04:06Z to 04:35Z, in three sittings. From the primary's `packages/data`, after 14:15Z,
   `pnpm run data:state-campaign:il -- --fetch 9`. It prints the folder. Again with `--dir <that folder>` until
   it says all seven are whole: three or four sittings. Then
   `pnpm run data:state-campaign:il:prod -- --dry-run --dir <that folder>`. Read the counts (`reviewed` is 7, and
   no line says `reviewed, not taken`), the officials not loaded, and the governor's five cycles against the audit.
3. Done, 04:43:50Z: `scripts/state-campaign-il-switch-on.sql`, by the gated line in its header.
4. Done, 04:44:05Z to 04:44:38Z: `pnpm run session:wait-for-gate:prod --expected-minutes 5 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "Illinois state campaign money" --then "pnpm run data:state-campaign:il:prod -- --dir <that folder>"`.
   Then step 2's dry run again: it plans nothing. Then `pnpm run data:state-campaign:il -- --remove --dir <that folder>`.
5. The workflow, `.github/workflows/state-campaign-il.yml`. It starts by hand only. Run it once: whether the
   state's site answers a GitHub runner is not known. Done, 2027-01-01 (run 53090254453): **the site answers a
   GitHub runner**, all seven files in 1,355 s at 0.95 MB a second, the whole job 23.5 minutes. It also wrote
   the 32 names above; the decoding is fixed since (cc-541). **Its monthly slot is built and held** (cc-544): the 5th
   at 16:00Z, after the morning's files, and from 2027-02 after the last day the state's list may take to name the new
   legislature (02-04). The `job_registry` row and the canary's are in
   `supabase/held/fix1563_illinois_monthly_slot.sql`, and the route already knows the workflow. What is left is that
   push and, after it, the line in `vercel.json` that starts the run: §Four held files, one push. Until then it
   starts by hand only.
6. The page.

**The way back.** `scripts/state-campaign-il-switch-off.sql` stops the writes. `scripts/fix1563-revert-state-campaign-money.sql`
drops both tables, which nothing else reads; on prod that is destructive SQL and waits for Craig's word.

### Windows-Specific: Exit Code Fix

On Windows, Node.js pipelines may crash with **exit code 3221226505** (Windows/Node libuv issue). This is fixed in the codebase by appending:

```ts
main().then(() => setTimeout(() => process.exit(0), 500));
```

If a new pipeline crashes with this exit code, apply the same pattern.

---

## Resource Management

### Current Monthly Costs (post-cutover, April 2026)

| Service | Plan | Cost | Notes |
|---------|------|------|-------|
| Supabase | **Pro** | $25/mo | Cutover 2026-04-22; 250 GB egress, 8 GB DB |
| Vercel | **Pro** | see note | `[skip vercel]` still useful. Plan corrected FIX-1194 (was recorded as Hobby); the **cost cell is unverified** — read it from the billing API, `reference_vercel_billing_charges_window` |
| Anthropic | Pay-as-you-go | ~$0.60/mo | Self-imposed $3.50 budget cap |
| Cloudflare R2 | Free | $0 | 10GB free tier |
| Mapbox | Free | $0 | 50k map loads/mo free |
| **Total** | | **~$25.60/mo** | |

### Plan Limits

**Supabase Pro:**
- Egress: 250 GB/month (overage metered, not hard-capped)
- DB size: 8 GB included, auto-scales
- Storage: 100 GB
- PITR retention: 7 days

**Vercel Pro:**
- Fluid Active CPU / invocations / Fast Origin Transfer: Pro allowances, metered
- **Cron jobs: sub-daily allowed.** The "once per day maximum" recorded here
  until FIX-1194 was a Hobby limit that stopped applying at the April cutover —
  `platform-snapshot/route.ts:10-11` says so, and four sub-daily entries have
  been live in `vercel.json` since FIX-1127/FIX-1130 (Hobby rejects those
  expressions outright, so their existence is the proof).

### Vercel crons (`apps/civitics/vercel.json`)

| Path | Schedule (UTC) | What it does | `CRON_DISABLED` |
|---|---|---|---|
| `/api/cron/nightly-sync` | `0 2 * * *` | Canary marker + grant-expiry sweep; the real nightly is GHA | yes |
| `/api/cron/notify-followers` | `0 3 * * *` | Follower notification fan-out | yes |
| `/api/cron/platform-snapshot` | `0 * * * *` | Platform snapshot, both halves in order (FIX-1127, off GHA). Hourly since FIX-1411's retry (cc-454): the status half's firing lights the swap-in sample after it. FIX-1292 R7 split it for a day (2026-10-10 → 10-11, cc-213 → cc-216) | no |
| `/api/cron/platform-snapshot/usage` | `30 * * * *` | The usage half alone (the usage write and every alert pass), between the parent's firings, so it keeps 30 minutes (FIX-1411). `/status` has no cron | no |
| `/api/cron/front-door-watch` | `*/15 * * * *` | Front-door wedge detector (FIX-1130) | no |
| `/api/cron/cron-watchdog` | `*/2 * * * *` | Fires **both** budget watchdogs (FIX-1194) | yes |
| `/api/cron/gha-dispatch/irs990` | `0 15 * * 2` | STARTS `irs990.yml` (FIX-1424); no `schedule:` fallback | yes |
| `/api/cron/gha-dispatch/audit` | `0 17 * * 2` | STARTS `audit.yml`, the weekly integrity audit (FIX-1424); no fallback | yes |
| `/api/cron/gha-dispatch/crs-summaries-request` | `*/5 * * * *` | STARTS `crs-summaries.yml` (`max_minutes` "15") only on the dispatcher's request stamp, and consumes it (FIX-1455, cc-318); the Saturday `0 10 * * 6` slot is gone | yes |

**Who starts the GitHub workflows (FIX-1218, FIX-1424).** GitHub runs a
`schedule:` workflow when it gets to it, hours late. So every workflow that
touches prod is started by a Vercel cron on `/api/cron/gha-dispatch/<stem>`,
which POSTs `workflow_dispatch` and stamps `pipeline_state.gha_dispatch_<stem>`
on every call (`dispatched` / `refused` / `error`). `nightly-request`,
`sync-canary-check` and `platform-snapshot` keep a `schedule:` fallback. irs990
(Tue 15:00Z, after Sunday's fec_bulk and the post-landing pass) and the audit
(Tue 17:00Z) have none since cc-292. A second start hours later is what moving
them fixed. Those two registry rows read
`gha-dispatch:<stem>` on their `at` slot; the dispatcher never loops an `at`
row. crs-summaries is a dispatcher unit since cc-318: the tick arms it and
`crs-summaries-request` fires it (§The CRS walker as a dispatcher unit).
`fixes-housekeep.yml` and `refresh-disposable-emails.yml` touch no database and
stay on `schedule:`.

**What the canary watches (FIX-1218, FIX-1460).** `gha_dispatch_refused` (the
stem's last stamp is not `dispatched`) and `gha_dispatch_stale`, both
report-only. Since cc-324 the stems come from `job_registry`: every row whose
`unit_call` is `gha-dispatch:<stem>`, so a new row is watched with no code
edit. Each is judged by its rule:

| rule | stems today | stale when |
|---|---|---|
| `at` / `by <cron>` — a slot | nightly, sync-canary-check (25 h); platform-snapshot (0.5 h); irs990, audit (169 h) | the stamp is older than the cron's period plus slack: monthly 745 h (one day, 1 to 28, every month; cc-544), weekly 169 h, daily 25 h, sub-hourly three periods. An absent stamp is stale only once the row's `updated_at` is older than that limit (and not before a `DISPATCH_FIRST_SLOT` entry) |
| `stale_after …` — a request-gated walker | crs-summaries, bill-details | **by its request, not its stamp's age** (a walker rests for days on `next_due_at`, and a hold leaves it unarmed for hours): `gha_dispatch_request_<stem>` reaped `missed`, or unconsumed 25 min after `requested_at`, or a `dispatch_log` `missed` row in the last 24 h newer than the stem's stamp. No request key means never armed: not stale |
| anything else, or a cron it cannot size | — | `unjudged (<rule>)` in the detail, counted in neither condition |

The `dispatch_log` read is the one that sees a dead route. Step 3b reaps a
request `missed` at +20 min and the ARM re-arms in the same tick, replacing the
key, so at the daily read the key shows only a fresh request. The stale detail
names the condition and the request's instant, and ends with each stale stem's
Vercel path (`<stem>-request` for a `by` / `stale_after` row). A failed or
empty registry read falls back to `FALLBACK_DISPATCH_STALE_HOURS` (the six-stem
hand list as it stood, crs-summaries at its old 169 h). The stale detail then
begins `registry unread — judged on the fallback list`, and the meta row's
`metadata.gha_dispatch_source` reads `fallback`, not `registry`.

- **Run one by hand:** `gh workflow run irs990.yml` (or `audit.yml`,
  `crs-summaries.yml`). The concurrency group serializes it against a
  dispatched run.
- **The audit's push** rebases onto `main` and retries once after 20 s
  (FIX-1431). A second rejection fails the step and leaves that day's report off
  `main`, so a hand dispatch writes it again.
- **Read the start:** `gh run list --workflow irs990.yml -L 3` (event
  `workflow_dispatch`, `createdAt` within minutes of the slot) and the stamp:
  `SELECT value FROM pipeline_state WHERE key = 'gha_dispatch_irs990'`.
- **Revert:** the app half first (the allowlist entry in
  `apps/civitics/src/lib/gha-dispatch.ts`, the cron here, the workflow's
  `schedule:` block), then `scripts/fix1424-revert-gha-dispatch-starts.sql`.

**The two firing paths, and how to tell them apart.** `cron-watchdog` does not
replace pg_cron's `cron-job-budget-watchdog` and `derived-mvs-unit-watchdog` —
both still run every two minutes and are unchanged. It is a second, independent
path that needs no pg_cron background worker, because the failure the watchdogs
exist to catch (fork starvation under a large landing) is the same one that
stops pg_cron firing them: on 2026-08-31 06:06–12:05 UTC every watchdog firing
failed `job startup timeout` and nothing was bounded for six hours (FIX-1123).

Both paths are idempotent by construction — the ledger is keyed on `runid`
(PRIMARY KEY) and the unit watchdog guards on `metadata ? 'watchdog_canceled_at'`
— so racing them cancels a target at most once. **`cron_job_budget_action.acted_via`
records which path acted**: `pg_cron` (the default the inner INSERT stamps) or
`vercel` (re-stamped by `run_cron_watchdogs()` for the runids of its own call).
A `vercel` row inside a window where pg_cron's own firings show `job startup
timeout` is the receipt that the second path did the work the first could not.
Read it with:

```sql
SELECT acted_at, jobname, age_seconds, budget_seconds, acted_via
FROM public.cron_job_budget_action ORDER BY acted_at DESC LIMIT 20;
```

It also renders in the daily receipts, §9 "The forker".

### Conserving Resources

**Supabase egress:**
- Pause the project when not actively developing: Supabase Dashboard → Settings → Pause
- Close dashboard browser tabs (each auto-refresh = DB queries)
- The delta connections pipeline (~25KB egress) vs full re-run (~114MB) — always prefer delta

**Vercel Fluid CPU:**
- Cloudflare's `Common Exploit Paths` WAF rule blocks the PHP/WordPress scanners that burned CPU before proxy was enabled (Bot Fight Mode is off by design — see `docs/CLOUDFLARE.md`)
- Use `[skip vercel]` on all non-release commits
- `[skip vercel]`-only and docs-only pushes: zero Vercel build cost — since
  FIX-1359's `ignoreCommand` (2026-10-28); before it every push built

### Emergency Kill Switches

Set these in Vercel Dashboard → Settings → Environment Variables (no code deploy needed):

| Variable | Value | Effect |
|----------|-------|--------|
| `CRON_DISABLED` | `true` | Stops the three **Vercel** cron routes that honour it (`/api/cron/nightly-sync`, `/api/cron/notify-followers`, `/api/cron/cron-watchdog`). It does **not** stop `platform-snapshot` or `front-door-watch` (neither reads the flag — both are watchdogs, on purpose), **not** the GitHub-Actions nightly, and **not** any of the 38 pg_cron jobs — see `docs/ops/prod-holds.md` for what does (FIX-1173). Note it DOES silence the Vercel half of budget enforcement while leaving pg_cron's half running (FIX-1194) |
| `SUPABASE_AVAILABLE` | `false` | Prevents 10-second timeout burns when Supabase is paused |
| `CONNECTIONS_PIPELINE_ENABLED` | `false` | Disables connections pipeline |
| `AI_SUMMARIES_ENABLED` | `false` | Disables AI summary generation (officials/proposals summaries, the ai-summaries pipeline). Since FIX-311 it no longer covers the tagger or the narrative — each AI feature has its own switch below, and `"false"` forces it off whatever the DB switch says (`packages/db/src/kill-switches.ts`) |
| `AI_NARRATIVE_ENABLED` | `false` | Disables `/api/graph/narrative` (the graph header ✨ Explain button) |
| `AI_TAGGER_ENABLED` | `false` | Disables the AI tagger (enrichment-queue tag work) |
| `CHORD_DATA_ENABLED` | `false` | Disables chord diagram data queries |

**When pausing Supabase:** Always set `SUPABASE_AVAILABLE=false` in Vercel first to prevent functions from timing out on dead DB connections.

### The dispatcher's memory dials (FIX-1354)

Two rows of `public.platform_dials` decide when the dispatcher stops arming
work because the box is short of memory. Both read the on-box mirror
`pipeline_state.box_health_mem`, which `/api/cron/box-health` (Vercel, every
2 min) writes:

| dial | default | what it excludes |
|---|---|---|
| `swap_ceiling_mb` | 1018 | **every pick.** When swap in use is ≥ this, `box_is_saturated()` reads `saturated / reason memory`, and the tick logs `skipped` / `box: memory`. The GitHub-Actions nightly is included: its `by 0 21 * * *` window lapses to the GHA `schedule:` fallback. The `box_backoff_gate` START gates and the per-chunk backoffs of the four heavy rollups back off on it too |
| `headroom_target_mb` | 150 | **one due row.** When MemAvailable − the row's `cap_mb` (default 64) is < this, the row waits as `headroom: <avail> MB avail − <cap> MB cap < 150 MB` in `dispatch_log.excluded`. Since FIX-1357 (2026-10-28) a 64-cap crawl needs ≥ 214 MB and the 128-cap `refresh-derived-mvs-daily` ≥ 278 MB (at the old 128 / 256 caps: 278 / 406) |

- **A stale mirror fails open.** If the route has not written for longer than
  the probe's freshness (180 s), neither dial excludes anything. The tick's
  `box.thresholds.memory.mem_stale` reads `true`, and
  `get_dispatcher_status().mem_stale_ticks_24h` counts it. The on-box clauses
  (`stale`, `fork_failures`) still fail closed.
- **Moving a dial is one UPDATE.** For example `UPDATE public.platform_dials
  SET swap_ceiling_mb = 1024;` (any value above SwapTotal turns the ceiling
  off) or `SET headroom_target_mb = 0` (turns the per-row test off).
  `pause = true` stops everything. `scripts/fix1354-revert-box-gate-memory-rules.sql`
  is the full revert.
- **A planned restart is the lever for the creep until the tier changes.**
  The 2026-10-26 census (`docs/audits/2026-10-26-box-memory-census.md` §M1)
  shows swap back at ~420 MB within 2 h of the 10-25 reboot. On the previous
  uptime it read 912–926 MB on day 8 and P50 981 MB on day 13; on day 17 the
  box wedged. MemAvailable does not show the creep (median ~387 MB on day 1 and
  on the creep days alike), so watch swap: a quiet-window restart around day 10
  of uptime resets it. **Standing since 2026-11-22 (Craig): the project is
  restarted every Saturday evening Pacific before a drop landing, from the
  dashboard, until the compute tier changes; a clean restart keeps every
  instrument (playbook D13).** The receipt: on uptime day 18, with no
  Saturday restart, prod stopped answering in the pass after Sunday 11-22's
  landing, between cc-311's last pre-push read (~00:24Z 11-23) and Craig's
  look at 01:53Z. The dashboard's Disk IO consumed read 18 % for 11-22 and
  100 % for 11-23 (read 01:58Z). Craig restarted the project from the
  dashboard; `pg_postmaster_start_time()` reads
  `2026-11-23 02:03:20.499412+00`. The cause is unread; cc-313 reads it.
  **Since 2026-12-20 the restart has two triggers instead of a weekday:** the
  next block.

**When to restart (Micro).** Craig's rulings of 12-20, 12-21 and 12-23. Either
line calls for one:

- **The 900 line:** a sample of swap at 900 MB or over outside the daily
  backup's hour (11:10–12:10Z), or two samples running inside it. **One sample
  inside the hour, alone, is printed and not acted on.**
- **The 650 line, a step:** the lowest swap over 90 minutes, both ends in, is
  650 MB or over. The day's highest such floor is the number to compare. A
  90-minute span counts when it holds at least 36 samples.

A restart for a standing step is taken inside a landing's hold, not on its own.

*Where to read them.* The receipts print both lines each day in §9's box-health
block, with the backup hour's peak, the day's swap without that hour, and what
swap did in the four minutes after each `:00`. `forker.memory_day.restart_lines`
holds the same numbers (`packages/data/src/lib/restart-lines.ts`). They judge
the receipts' window, 21:00Z to 21:00Z, so a step at 23:30Z is in the file dated
two days later. Nothing pages on them, and no dial or canary condition reads
them.

*Why 90 minutes.* A shorter window reads an ordinary hour as a step. Swap can
stay 100 MB or more up from one hourly status run to the next: by +108 MB from
10Z and +140 MB from 16Z on 12-23, and by +107 MB from 09Z on 12-25. That is three
of the 124 hours from 05:00Z 12-23, when the run went hourly, to 21:14Z 12-28 (the
hour's median, from four minutes after the run is due, against the ten minutes
before; the backup hour and the next left out). The middle hour moves +6.5 MB.
While the run was half-hourly it was 19 hours of 669, so the longer gap has not
made it commoner (cc-515). Over the banks of 11-19 →
12-24, a 30-minute floor reached 650 MB on four days (12-10, 12-11, 12-13,
12-23) and a 60-minute one on three. The 90-minute floor reached it on two,
12-10 (666) and 12-13 (663), the days a step stood
([the swap audit](audits/2026-12-11-swap-step.md)).

**The ring banks itself (FIX-1540).** The ring holds 30 hours. The nightly's
receipts job and the canary's run each send all of it to R2 as
`ring/ring-<read_at>Z.json`, about 645 KB, after their own work is done.

- **Fill the folder:** `pnpm --filter @civitics/data data:ring:pull`. It takes
  the files `../Claude/civitics/ring/` lacks, then prints the folder's banks
  joined: samples, largest gap, shared samples that disagree, and every span no
  bank holds. `--dir <folder>` names another folder; `--join-only` leaves R2
  alone.
- **A bank that failed** is one line in that run's log, `[ring] NOT banked at
  <key>: <reason>`. It changes nothing else, and the next run's bank covers it
  unless 30 hours pass without one.
- **By hand, the fallback:** `data:box-health:series --hours 30 --json` into
  `ring-<read_at minute>Z.json` in the same folder. A hand run of the receipts or
  the canary uploads nothing: `.env.local` carries prod's keys, so the upload
  runs only on GitHub's runner.
- **Nothing deletes them.** Each workflow runs up to twice a day (the dispatch
  and its `schedule:` fallback), so up to four files a day, about 0.9 GB a year.

### The login roles' memory GUCs (FIX-1356) and the caps rule (FIX-1357)

Since 2026-10-28 01:22:53Z, `pg_db_role_setting` in database `postgres` reads:

| role | setconfig |
|---|---|
| `postgres` | `{statement_timeout=3h, work_mem=64MB, max_parallel_workers_per_gather=0, hash_mem_multiplier=1}` |
| `authenticator` | `{max_parallel_workers_per_gather=0, hash_mem_multiplier=1}` (its global row — `safeupdate`, 8 s / 8 s — is separate and untouched) |

The server itself stays at `max_parallel_workers_per_gather 1` and
`hash_mem_multiplier 2`.

- **Why these two roles.** `postgres` is every pg_cron unit (each firing is a
  fresh login), every gated push, every ad-hoc read and the GHA direct
  connections. `authenticator` is PostgREST's login, so it covers every
  request. Role settings apply at LOGIN; `anon` / `authenticated` rows would be
  inert for these.
- **What they buy.** Parallel 0 removes the DSM-segment class (cc-182/188, the
  10-07 swap storm). At 1 the request path's heavy-entity FR reads planned
  `Gather Merge`. Multiplier 1 halves every hash node's peak (64MB → 64 MB per
  node for jobs, 128MB bodies → 128 MB); a hash that no longer fits spills to
  batches — IO, not swap.
- **How to read them.** Read the catalog row, plus `pg_settings.reset_val` from
  a session whose `pg_stat_activity.backend_start` postdates the change.
  Supavisor hands back warm backends, so a plain `db-query --prod` can show the
  old value (playbook C12). `db-query --prod`'s prelude sets the parallel GUC
  to 0 itself; `RESET` it first to see the role value.
- **Mechanism.** `ALTER ROLE … IN DATABASE postgres SET` works for USERSET
  parameters on roles `postgres` administers. `has_parameter_privilege` cannot
  tell you so — it reads f even for `work_mem`.
- **Reverts.** `scripts/fix1356-revert-parallel-hash.sql` RESETs all four (no
  prior entry existed). Revert FIX-1357 with it:
  `scripts/fix1357-revert-cap-mb.sql`. Both run with
  `node scripts/db-query.mjs --prod --call --yes-i-mean-prod --file …`.
- **The caps rule.** `job_registry.cap_mb = work_mem × hash_mem_multiplier`
  for a row whose body (or its one callee) sets `work_mem`, or inherits the
  `postgres` role's 64MB. VACUUM rows are `maintenance_work_mem` (64) and do not
  scale. GHA rows stay 128. Re-derive every cap when the multiplier, the role's
  `work_mem` or a body's `SET work_mem` moves — the headroom dial reads them
  (the table is in `20261028001000`'s header; `fix1357-caps.test.ts` pins it).

### Disk IO budget (FIX-1375)

The Micro instance bursts disk IO from a daily budget. Its baseline is 87 Mbps
(~10.9 MB/s) and its burst 2,085 Mbps. Supabase → Reports → Database → **Disk
IO consumed** shows the UTC day's percentage. Quiet days read **1 %**. The
drop-night Sunday read **17 %** (11-01). The Monday after read **88 %** by
05:40Z and stayed 88 % (11-02). The post-landing tail costs ~5× the landing.
The 11-02 figure never reached 100 % although the box throttled for 4 h, so
read the dashboard as a lagging, aggregated number, not a live gauge.

**The throttle signature:** pg_cron `job startup timeout`s in bursts, with
clean 15-minute gaps between them. load1 ≫ 2 vCPUs (16–31), ring samples go
missing, and units run 6–28× their walls (rule-taggers-daily 5,180 s against
p50 186 s). Memory stays FLAT: MemAvailable 212–447 MB, swap ≤ 620 MB. That
flat memory is what tells it apart from the swap wedge (playbook C13). The
disk series in the box-health sample (FIX-1375, since 11-03) reads it
directly. `pnpm --filter @civitics/data data:box-health:series` shows
`rd_MB/s`, `wr_MB/s` and `io%` per 2-min sample, and receipts §9 has the
day's IO line. An IO-bound unit at full burst reads ~28 MB/s at io_time
~100 % and ~3,000 reads/s (the gp3 volume's IOPS ceiling). Idle is < 0.1 MB/s
at < 1 %. A throttle is the same ~100 % at a fraction of the MB/s and IOPS.
The on-box mirror (`pipeline_state.box_health_mem`) carries the eight rate keys
and the nine raw counters since `20261104005000` (FIX-1375's mirror half)
reached prod on 11-07. The first stamped sample is 01:06:23Z (`io_time_pct` 1).

**The `shared_buffers` halving's IO curve (FIX-1379; cc-255's before, cc-263's
after; the verdict is the census's M4′).** The halving trades RAM
for `/data` reads: root reads (swap and file faults) may fall while `/data`
reads rise. Measures are p50 / p95 / max:

| window | /data read MB/s | all-disk read MB/s | io_time % | min ≥ 90 % | reads/s | rated |
|---|---|---|---|---|---|---|
| 11-03 02:58Z → 11-04 01:06Z (cc-259, the first 24 h) | 0.04 / 18.95 / 133.65 | 0.88 / 30.83 / 151.53 (all-disk total) | 0.2 / 28.5 / 100 | 10 | — | 663 of 664 |
| 11-04 00:14Z → 11-05 00:12Z (cc-255 read 3(k)) | 0.04 / 1.57 / 102.33 | 0.63 / 9.17 / 117.53 | 0.1 / 3.7 / 87.8 | 0 | 1.7 / 72.9 / 2,566.1 | 718 of 719 |
| 11-05 01:00Z → 01:58Z (the last hour before the restart) | 0.01 / 0.25 / 0.52 | 0.43 / 6.48 / 12.86 | 0.1 / 0.7 / 1.9 | 0 | 0.9 / 9.2 / 35.4 | 30 of 30 |
| **after:** 11-05 02:00Z → 02:46Z (the first 47 min at 128 MB) | 0.1 / 2.5 / 23 | 1.33 / 13.97 / 28.29 | 0.2 / 8.4 / 17.3 | 0 | 2.3 / 149.2 / 185.6 | 24 of 24 |
| **after:** 11-05 18:56Z → 11-07 00:58Z (30 h, all the ring holds; cc-263) | 0.08 / 1.7 / 97.53 | 0.71 / 9.8 / 103.16 | 0.2 / 3 / 100 | 2 | 2 / 74.42 / 3,057.5 | 899 of 899 |
| **after:** 11-06 00:58Z → 11-07 00:58Z (24 h; cc-263) | 0.08 / 1.69 / 97.53 | 0.71 / 9.48 / 103.16 | 0.2 / 2.81 / 100 | 2 | 2.1 / 73.7 / 3,057.5 | 720 of 720 |

The first sample after the boot (02:00:22Z) is the pool refilling: /data 23
MB/s, all-disk 28.29, io_time 17.3 %, 185.6 reads/s. By 02:06Z it was back at
idle. **Swap refilled in minutes, not hours:** 298 MB at 02:00:22Z, 484 at
02:02Z, 518 at 02:04Z, then 365–495 through 02:46Z. Before the restart it was
493. At 02:46Z resident Shmem was 64.3 MiB, so ≥ 63.7 MiB of the 128 MB pool
already sat in swap (≥ 171 MiB of 256 before). One hour says nothing about
the floor or the creep. The verdict is M4′'s.

**What the two days read (cc-263).** Quiet-day /data reads did not rise, so the
page cache took the load the pool gave up. The two minutes ≥ 90 % in the 30 h
row are one sample, 11-06 21:14Z, the nightly's start. The 11-06 line's 12
minutes cannot be placed: its window closed 20:58Z on 11-05 and the ring holds
only 30 h, so they fell out of it before the read. contract-flow's sorts remain
the likely cause by inference only. Daily rates since the host's boot:

| read per day | before (11-03 → 11-05) | after (11-05 02:46Z → 11-07 00:58Z) |
|---|---|---|
| root | ~183 GB | **~176 GB** |
| /data | ~156 GB | **~108 GB** |
| swap-in | ~36.9 GB | **~32.4 GB** |

Root and /data stand at 2.599 / 2.404 TB. The two windows are not like for
like: the before window held Tuesday's weeklies and the after window held
contract-flow. Swap-in is only ~18 % of root's reads, so the swap read is not
the whole of root's budget.

**Root's mean read size is the attribution instrument** (FIX-1397, cc-267).
Bytes and fault counts cannot say what the rest of root's reads are
(pgmajfault × 4 KiB is a floor). The sampler counts reads completed on every
whole disk from 2026-11-11 01:11Z, and the receipts' §9 Root budget line prints
`root mean read N KiB (M reads)`: ~4–8 KiB is page-sized (faults and swap: the
memory ceiling spending the IO budget), 64 KiB and up is file-backed
sequential. The first calibration, idle at 00:20Z 11-11: root 212 reads/s at
7.9 MB/s, mean **36.4 KiB**, neither shape; /data 3.6 reads/s at 15.0 KiB.

| receipts file | root GB | swap-in GB (share) | reads | hours | root mean read |
|---|---:|---:|---:|---:|---:|
| 2026-11-12 (cc-271, FIX-1397) | 176.6 | 31.4 (17.8 %) | 6,402,477 | 19.8 of 24 | **21.7 KiB** |
| 2026-11-13 | 195.1 | 34.7 (17.8 %) | 8,969,268 | 24 | **21.2 KiB** |

The whole-day mean is between the two shapes too, and the mean alone cannot
split them. If each swap-in read is one 4 KiB page, swap-in is 94 % of the
reads, and the other 6 % carry ~315 KiB each. If each is a 32 KiB cluster,
swap-in is 12 % of the reads.

**A sweep chain's IO shape (11-07, cc-263).** Two sweeps at once reach the gp3
3,000-IOPS ceiling at full burst: five samples, 01:14 → 01:22Z, read io_time
96–100 %, 2,207–3,061 reads/s, /data 26–45 MB/s, queue 20–49. That is ten
minutes ≥ 90 % with load1 ≤ 2.41, MemAvailable ≥ 219, swap ≤ 445 and 0 startup
timeouts in 86 cron runs, so no throttle. The Dec 1 slots are 30 minutes apart
and should not overlap.

- **Since the host's boot**, read 01:58:22Z: root has read **2.253 TB** and
  /data 2.193 TB, with swap-in 453.1 GB. cc-262 read 1.89 / 1.88 TB at
  11-02. **The planned restart did not reboot the host.** The raw counters
  ran on across it (/data read bytes 2,193,289,869,312 at 01:58:22Z →
  2,195,620,628,480 at 02:00:22Z), so the sampler rated straight through
  with no counter-reset gap.
- **The receipts' §9 IO lines:**
  - 11-04: 0.04 / 22.66 / 133.65; io_time 47.8 / 100 %; 10 min ≥ 90 %.
  - 11-05: 0.04 / 1.57 / 102.33; io_time 3.7 / 74.4 %; 0 min ≥ 90 %.
  - 11-06: 0.09 / 14.18 / 134.01; io_time 31.2 / 93.4 %; 12 min ≥ 90 %.
  - 11-07: 0.07 / 1.72 / 97.53; io_time 3 / 78.8 %; 0 min ≥ 90 %.
- **The dashboard's daily Disk IO consumed (Craig, 11-05):** 11-02 88 %,
  11-03 9 %, 11-04 1 %, 11-05 1 %. 11-06 and 11-07 were not read.

**The `io:` rung (FIX-1375, cc-264).** `box_is_saturated()` reads two reasons
from the on-box mirror, checked after `memory` and before `watchdog_wall`:

- **`io_throttled`:** `io_throttle_until` is in the future.
- **`io_saturated`:** `io_busy_streak` ≥ `io_samples`.

The tick's skip row reads `box: io_throttled` / `box: io_saturated`. **A
recorded hold reads at ANY mirror age** (FIX-1392 H1, cc-267, landed
2026-11-11 01:10:43Z): the throttle starves the route that freshens the mirror,
so a hold must outlive the mirror going dark, and it expires on its own instant
(≤ `io_throttle_hold_min` after the last throttle sample). A stale mirror's
**streak** and swap stay fail-open (FIX-1354 D1), and an absent mirror reads
nothing. The route needs no code: `record_box_health_mem()` derives both keys
from its previous row, and a caller cannot set either. A sample with no
`io_time_pct` carries the streak.

| dial (`platform_dials`) | default | meaning |
|---|---|---|
| `io_time_pct_ceiling` | 90 | a rated sample at or over this counts. The IOPS ceiling reads 97–100 %, idle < 1 %. |
| `io_samples` | 3 (prod **2** since 2026-11-11 01:10:43Z, FIX-1399) | consecutive samples. At 2 (~4 min) the rung holds on the second throttle sample: cc-266's replay of 11-09 set five holds, all at ≤ 12 MB/s, where 3 set two; saturated minutes 16 → 40 per 30 h. Revert: `scripts/fix1399-revert-io-samples-3.sql`. |
| `io_mbps_floor` | 12 | all-disk MB/s at or under this, with the streak standing, is the throttle signature. The baseline is ~10.9 MB/s. |
| `io_throttle_hold_min` | 60 | how long the hold outlasts the last such sample. A throttle ends when the bucket refills. |

**The brake:** `UPDATE public.platform_dials SET io_time_pct_ceiling = 101;`. The
sampler clamps at 100, so the streak stays 0 from the next sample. A hold already
set stands until it expires. Full revert, in this order:
`scripts/fix1392-revert-io-hold-stale.sql`, `scripts/fix1398-revert-status-readings-io.sql`,
`scripts/fix1399-revert-io-samples-3.sql`, `scripts/fix1377-revert-prod-op-gate-d.sql`,
then `scripts/fix1375-revert-io-rung.sql` (each guard names the body the one before
it restores).

**Who it reaches.** It excludes every arm at the tick's step 4, and no cancel path
reads it. But it is a `box_is_saturated()` reason, so every reader inherits it, as
they do `memory` and `stale`: `box_backoff_gate()` at the start of the donor,
agency, contract-flow and weekly-tagger units, and the chunk loops of
`donor_rollup_rebuild_bulk` (partial; `stale_after 12 hours` makes the rest wait
12 h) and `refresh_agency_staffing_rollup` (no cursor; the next firing redoes the
dirty set). A running chunked unit backs off at its next chunk boundary. Its own IO
can trip that.

**The status call shows it** (FIX-1398, cc-267). `get_dispatcher_status()->'box'`
carries, from the newest tick row with box readings: `io` (`{io_time_pct,
all_mbps, reads_ps, busy_streak, throttle_until}`), `thresholds_io` (`{ceiling,
samples, mbps_floor, hold_min}` as that tick read them; the dials now for a row
stamped before the rung), `mirror_age_seconds` and `mem_stale` beside `memory`
and `thresholds_memory`. A blind rung reads `mem_stale true` with a large
`mirror_age_seconds`. `->'dials'` lists the four io columns. The tick row's own
`dispatch_log.box` is the same object; note the path is `box->'io'`, not
`box->'readings'->'io'`: the tick stores `box_is_saturated()->'readings'` as `box`.

**What the replay says.** Fri 11-07 01:14–01:22Z's sweep chain read 95.9–100 % at
31–51 MB/s. The streak reaches 3 at 01:18Z and clears at 01:24Z, and `io_throttled`
never fires. donor-party's 01:17:11Z arm is admitted; fe-crawl's 01:21:11Z and the
ecs sweep's 01:23:00Z wait for the first tick after 01:24Z. On 11-02 the census reads
it as refusing the 04:47–04:57Z, 06:01Z and 06:37Z arms and leaving 03:51Z alone.
That one is inferred from the walls: the sampler started 11-03.

**The first receipt (Mon 11-09, cc-266).** It fires and refuses on a fresh mirror: 4 `box: io_saturated`
and 37 `box: io_throttled` skips, under holds set at 08:32Z and 14:23Z (ecs window 4 at 4.8–7 MB/s). The
second hold refused every tick to 15:23Z. It was **silent through the two stalls**, 05:00–07:34Z and 10:20–11:06Z (306 startup
timeouts; 11-02 had 270). The ring gapped 24–38 min, `mem_stale` failed open, and `fork_failures` did the
refusing. donor-rollup-refresh armed into a standing throttle at 08:39:49Z on a 404 s mirror. The 64–89 %
throttle samples reset the 90 % streak (FIX-1392). The match was the donor bulk's `_drb_fe` staging (FIX-1393).

**The staging bound has not run yet** (cc-271, 11-13). The bound is FIX-1393's
2,400 s `transaction_timeout`. donor-rollup-refresh armed four times from the
11-11 landing to 11-12 22:03Z. All four were caught-up exits before the `SET`:
the horizon equals the watermark (11-08 22:57:25Z), each took 0.1 s, and each
had 0 targets. No `cron.job_run_details` row carries a transaction timeout or
a lost connection. The first non-resumed staging comes after the Sun 11-15
drop night's `financial_relationships` writes.

**The gate.** `prod_op_gate` (d) reads the same keys for both classes:
`d:io_throttled` to the hold's instant, `d:io_saturated` for 10 min. Class B remembers
startup timeouts 3 h (`d:startup_timeout`, latest + 3 h). Class P remembers 10 min and
reads the live box (`d:box_<reason>`, 10 min). Over 14 d, the 10-25 wedge day out,
(d)'s startup-timeout hours read 7.1 at 60 min, 13.1 at 3 h and 4.0 at 10 min.
**Check (c) blocks 11:10–12:00Z every day** (since 2026-12-10 02:12Z; FIX-1492,
cc-388): it reads `pipeline_state.ec_crawl.blackout`, now
`[{"from": "11:10", "to": "12:00"}]` over the daily backup, so any gated prod
operation whose span meets 11:10–12:00Z (03:10–04:00 Pacific) reads
`c:blackout` and waits until 12:00Z (§The crawl's pace).

**The no-push rule is LIFTED** (Craig, Mon 11-09 20:39 PST, "3b"; written down
by cc-267). It was a calendar rule: no class-P push and no class-B op from the
drop night's 21:00Z until the ec-crawl's first post-landing
`entity_connection_stats_windows` pass completed (in practice Sunday 21:00Z →
Tuesday ~06:00Z). It existed because nothing in code read the disk when 11-02's
throttle armed heavy units into it. What guards a push now is code, and it does
not change: `prod_op_gate` (d) (class B remembers startup timeouts 3 h, class P
10 min plus the live box, both read the io keys), the `io:` rung (a hold honoured
at any mirror age since FIX-1392 H1), and the template's (d′) STOP row
(`docs/cc/PROMPT_TEMPLATE.md`, FIX-1377). → `docs/audits/2026-11-02-io-budget-census.md`.
Since cc-390 (Craig's rulings of 12-09) the (d′) row is class P's only: 3 or more `job startup timeout`s on any job in the last 60 min, a named status pair not counted → no push, with the gated command started at `:17–:24` or `:47–:54` (cc-401: (d) opens by `:12`–`:14` after a `:01` / `:31` pair, and the census pacer moves a wait launched in a quarter hour's first two minutes); class B's 3 h is the gate's code and the load1 clause is gone → [`docs/audits/2026-12-10-startup-timeout-census.md`](audits/2026-12-10-startup-timeout-census.md).

### The dispatcher's own hold (FIX-1444) and the restarted-run reap (FIX-1445)

*cc-303, `20261126002000`, on prod since 2026-11-26 03:47:24Z
(`dispatch_one_unit` `1f001294…`; carried unchanged through cc-318's `d0f5bf5b…`
and cc-360's `af6f430d…`, the live body since 2026-12-05 01:12:22Z, FIX-1484 /
FIX-1367 `20261203002000`). The rung reads a LOADED disk; an idle, spent box
reads idle, so the 11-22/23 arms went in between units on a clean box (cc-313).
The hold reads the dispatcher's own rows instead.*

**What holds.** Step 4b of `dispatch_one_unit`, after the box (a box skip is
logged as before) and before the census. While a hold is in force each tick
writes `skipped` with `hold: <kind> until <instant> (<set_by>)` and the box
readings, and arms nothing. The reaps (steps 3 and 3b) still run under it.
`pause` is different: step 2 exits before the reap. There are three kinds,
in one `pipeline_state` key, `dispatcher_hold`. The hold in force is the
latest `*_until` still in the future:

| kind | set by | until |
|---|---|---|
| `landing` | the `nightly` request live past `landing_after_minutes`, in 3b | first its start + `budget_seconds` (`provisional: …`), then at its reap now + `landing_quiet_factor` × its wall, ≤ 12 h |
| `stall` | a strike: a one-shot reaped `failed` on a stall class (`job startup timeout`, a user-request cancel, a transaction / statement timeout, `SSL connection has been closed unexpectedly`; never `server restarted`), or a `box: stale` / `fork_failures` skip with two more in the last 10 min | now + `stall_hold_minutes` × 2^(strikes − 1), ≤ 480 min; a strike > 24 h after the last is strike 1 |
| `manual` | a person, with `scripts/fix1444-manual-hold-six-minutes.sql` as the model | its own `manual_until` |

The landing fires on **Saturdays as well as Sundays**. Over the 35 days to 11-25,
weekday nightlies ran 617–1,387 s, Saturdays 5,572–6,440 s and Sundays
7,037–8,982 s (cc-303 read 2). So Saturday's quiet runs to ~03:50Z Sunday,
and the Saturday-evening restart usually falls inside it. Craig ratified that
("go as designed", 11-25 PST, cc-303).

**The ramp.** After any hold expires, the pick admits one unit at a time
until that hold's `until` + `ramp_minutes`. A clear tick within 5 min of a
`box: io_throttled` skip does the same, from now. A held-off row reads
`units: 1 live of 1 (ramp)`. An arm's reason ends `; ramp until <instant>`.

**The four dials** (`platform_dials`; **0 turns that part off**, one row UPDATE):
`landing_after_minutes` 30 · `landing_quiet_factor` 3 (either at 0 = no
landing) · `stall_hold_minutes` 120 (0 = no strike) · `ramp_minutes` 60
(0 = no ramp). A dial at 0 ignores what the key already holds for its part.

**Reading it.** `SELECT ticked_at, decision, reason FROM dispatch_log WHERE
reason LIKE 'hold: %' ORDER BY id DESC LIMIT 5;` and `SELECT value FROM
pipeline_state WHERE key = 'dispatcher_hold';`. The key is
`{landing_until, landing_set_by, stall_until, stall_set_by, strikes, strike_at,
manual_until, manual_set_by, ramp_until}`. Each setter merges only its own
fields, so no hold shortens another. `get_dispatcher_status()` shows a held tick
as `last_decision skipped` and `decisions_24h.skipped`; its `dials` object does
not list the four, because that body is pinned.

**A manual hold.** Run the model file through the gate (its header has the
line). To clear one, run the same upsert with `manual_until = now()`. It then
ramps like any other expiry. The prod receipt (cc-303, 11-26): written
03:54:50Z for six minutes. The 03:55 / 03:57 / 03:59Z ticks read
`hold: manual until 2026-11-26 04:00:50+00 (…)`, and the 03:55Z tick reaped
osar-vacuum before its hold row. The 04:01:00Z tick armed osdr-vacuum-analyze
with `; ramp until 2026-11-26 05:00:50+00`.

**The restarted run (FIX-1445).** A run the restart killed is `failed` /
`server restarted` with no `end_time`. The reap now ends it at
`pg_postmaster_start_time()` when it started before it, else now. It closes
the unit's `running` rows started inside it at that instant, so its row reads
`; closed N running row(s)`. It is not a strike.
- **12-14 (cc-419).** Craig restarted prod from the dashboard inside Sunday's
  landing hold. The postmaster started at 2026-12-14T01:31:48.11981Z; it had
  run since 11-23, 20.98 days. The VM rebooted (the ring's disk counters reset
  at 01:32:22Z).
- **Clean** by D13 (`scripts/restart-read-clean.sql`): pgss's `stats_reset` is
  still 2026-10-25T13:25:52Z, as are every `pg_stat_*` reset. `fec_emit_keys`
  holds 22,976,969 rows and `_drb_fe` 5,415,072.
- **The reap wrote nothing.** No run was killed. pg_cron launched nothing at
  01:31:00Z: runid 346860 (01:30:00Z) is followed by 346861 (01:32:00Z), so
  that minute's probe and dispatcher tick never started. There is no `server
  restarted` row, no `closed N running row(s)` reap and no strike. The hold's
  instant was unchanged on every tick either side (06:40:42Z, 214 rows).

**The revert.** Run `scripts/fix1444-revert-dispatcher-hold.sql` through the
gate. It restores FIX-1421's `142869d4…`, which never reads the key, and it
supersedes `scripts/fix1421-revert-reap-close.sql` as the live revert. The
columns and the key stay, inert.

**The by-hand fallbacks**, for a Sunday the body is not on prod (D13, proven
on the clone by `dispatcher-r18.test.ts`):
- **(A) `pause`.** Set `pause = true` once the nightly's reap row is in
  `dispatch_log`, with `max_concurrent_units = 1` for the morning after.
  Turn both off by Monday 14:15Z. This is the one to use.
- **(B) the rung's own hold.** Write
  `UPDATE pipeline_state SET value = value || jsonb_build_object('io_throttle_until', now() + interval '8 hours') WHERE key = 'box_health_mem'`.
  It survives a normal sample, and `box_is_saturated` reads `io_throttled`
  from it at any mirror age. But a throttle-shaped streak (io ≥ the ceiling
  for `io_samples` samples at ≤ 12 MB/s) **replaces** it with that sample's
  `at` + 60 min. So (B) holds only until the box really throttles, and from
  then on only 60 min past the last such sample. It is a second net, not a
  substitute for (A).

**Sunday's two looks.** Craig reads the remaining-balance chart at its
shortest window twice: when the nightly closes, and before bed.

### The CRS walker as a dispatcher unit (FIX-1455, FIX-1454)

*cc-318, `20261126004000`, on prod since 2026-11-26 08:09:53Z (`dispatch_one_unit`
`d0f5bf5b…`). The tick starts `crs-summaries.yml` itself, around the clock. Step
3b ends a one-row run on its own row and reaps a run its runner abandoned at its
budget (FIX-1454).*

**The row** (`job_registry` `crs-summaries`) and what each field buys:

| field | value | buys |
|---|---|---|
| `deadline_rule` | `stale_after 2 hours` | due 2 h after its last complete / partial `congress_crs_summaries` row, or at the `metadata.next_due_at` a run with nothing to take reports (FIX-1330) |
| `unit_call` | `gha-dispatch:crs-summaries` | the arm writes `gha_dispatch_request_crs-summaries`; `/api/cron/gha-dispatch/crs-summaries-request` (every 5 min) fires the workflow with `max_minutes` "15" and consumes the request |
| `pipeline` | `congress_crs_summaries` | the anchor; 3b's end (one row, no phase: reaped at once); the census's live read |
| `exclusion_group` | `proposals` | one congress.gov walker at a time. The key is shared: ~4,500 requests/h a walker, against a 20,000/h ceiling (cc-327) |
| `priority` | 5 | the lowest: any other due row goes first |
| `gates` | `{prod_session}` | a held session keeps it unarmed; the walker also stops between measures on one |
| `yield_to` / `yield_lead_seconds` | `{nightly}` / 2400 | no arm in the 40 min before the nightly's slot, or while it is live |
| `budget_seconds` | 2700 | the run + the poll + the runner's start. Past it, a running row is reaped `failed: GHA running past its budget` and closed; with no row at all, `failed: GHA no … row within 2700 s` |
| `cap_mb` | 16 | single-row writes |
| `idempotent_refire` | true | a missed fire is simply re-armed |

**The pace is two dials.** The rule sets how long the row rests; the request
target's `max_minutes` sets how long a run asks. Move the rule with one `UPDATE`
of `deadline_rule` (a migration, so the registry check reads it). Move the box in
`GHA_DISPATCH_WORKFLOWS` (`apps/civitics/src/lib/gha-dispatch.ts`); that is a
deploy. At 15 min / 2 h a run asks ~730 measures (~1.2 s an ask on a runner),
about ten runs a day. Prod's 4,988 bills and resolutions with no summary
(11-26) take ~7 runs to ask once. After that, each measure is asked again 7 days
after its last ask (`metadata.crs.asked_at` on its ref).

**Stop it.**
- **The row:** `scripts/fix1455-revert-crs-summaries-row.sql` through the gate.
  It takes the row out of the pick, and nothing starts the walker again until a
  commit restores a cron.
- **Everything:** `pause`.
- **A run in flight:** claim the session (it stops between measures), or
  `gh run cancel` (the open measure rolls back; the mark-killed step closes the row).
- **A hold** (landing, stall or manual) keeps it unarmed like any row, and the
  ramp after the hold admits one unit at a time.

**By hand.** `gh workflow run crs-summaries.yml` still works: an empty
`max_minutes` walks everything due, and `-f max_minutes=15` gives it a box. A
hand run shares the concurrency group and the key with a dispatched run:
- **A request queued behind it** waits in GitHub's queue and reaps `failed`
  at its budget. The ladder backs off (30 min, doubling) and nothing is lost:
  the hand run's own row advances the anchor.
- **Started while a request is pending,** the hand run is read as that
  request's run (its row is the first after the request). Past 2,700 s it is
  reaped as stranded and its row closed `reaped`. Its own completion then
  rewrites that row. So start a hand run with `-f max_minutes=15`, or under a
  manual hold.

**bill-details is a unit too** since cc-330 (`20261126008000`), a mirror of
this row with its own job, `unit_call` and pipeline (§The bill-details walker).
The two share group `proposals`, so the pick never arms one beside the other:
one walker on the congress.gov key at a time. A `group busy: proposals` skip is
the other walker's run, not a miss.

Read it:

```powershell
node scripts/db-query.mjs --prod --timeout 15s "SELECT ticked_at, decision, reason, unit_ms FROM public.dispatch_log WHERE job = 'crs-summaries' ORDER BY id DESC LIMIT 6"
node scripts/db-query.mjs --prod --timeout 15s "SELECT status, started_at, completed_at, metadata->>'stop' AS stop, metadata->>'asked' AS asked, metadata->>'written' AS written, metadata->>'next_due_at' AS next_due FROM public.data_sync_log WHERE pipeline = 'congress_crs_summaries' ORDER BY started_at DESC LIMIT 6"
gh run list --workflow crs-summaries.yml -L 6
```

### A registry row that shares its pipeline (FIX-1361) and the weekly's nets (FIX-1363)

A `by` / `stale_after` row's clock is its pipeline's newest complete|partial
`data_sync_log` row. Two dispatched rows that share a pipeline would satisfy
each other's slots, and a lapsed `by` slot writes no row. So since 2026-10-29
00:18:16Z, `job_registry.anchor_cadence` (`daily` | `weekly` | `monthly`, NULL
by default) keys the read on `metadata->>'cadence'`:

| pipeline | row | anchor_cadence |
|---|---|---|
| `refresh_derived_mvs` | `refresh-derived-mvs-daily` (`by 0 6 * * *`) | daily |
| `refresh_derived_mvs` | `refresh-derived-mvs-weekly` (`by 47 0 * * 2`) | weekly |
| `run_rule_taggers` | `rule-taggers-daily` (`by 30 6 * * *`) | daily |
| `run_rule_taggers` | `rule-taggers-weekly` (`by 0 16 * * 2`) | weekly |

- **The rule.** A row that shares its pipeline with another dispatched row
  MUST carry `anchor_cadence`, and its procedure must stamp `cadence` on the
  running row (both procedures here do). `dispatcher-r5`'s clone test fails on
  a shared dispatched row without it. The crawls share their pipelines with
  parked `at` rows only (ec-crawl / `rebuild-ec-incremental*`, fe-crawl /
  `financial-entity-totals-incremental`). Their rows stamp no cadence, so
  RETURNing one of those `at` rows needs the stamp first.
- **The rung order.** Since the same body (FIX-1362), a due row reads the
  cooldown, then `live`, then `headroom: …`. A running unit is never counted as
  a headroom exclusion.
- **refresh-derived-mvs-weekly's nets** (RETURNed `by 47 0 * * 2`, cap 128, the
  first of the five parked weeklies): the swap ceiling 1018 and headroom 150
  (it arms at MemAvailable ≥ 278); the 5400 s one-shot budget row and the */2
  watchdog; the procedure's 4200 s predictive budget (→ `partial`) and 900 s
  per-unit budget; `max_concurrent_units 2`; the I6 cooldown;
  `platform_dials.pause`.
- **Reverts.** `scripts/fix1363-revert-return-refresh-derived-mvs-weekly.sql`
  (the rule back to `at`; the hold row is the daily's cadence row and is not
  touched). `scripts/fix1361-revert-dispatcher-anchor-rung.sql` restores
  `64c8271e…`, then drops the column (pause first; WORKING ORDER in its
  header). A lighter net for one row is `UPDATE public.job_registry SET
  anchor_cadence = NULL WHERE job = '<row>'`.
- **A migration asserting a `rollup_watch_overrides` row** sees the gated push's
  own `prod session held: …` hold (`setGuardedHolds`). Accept it; cc-253's
  first push of the weekly's file refused on it and rolled back.

### A parked resumable comes back through its crawl (FIX-1365) and dpr's MOVE (FIX-1366)

A `resumable` row under `by` gets **one CALL per slot**: a `partial` is an
advancing row (the pick reads complete|partial), so the next CALL is the next
slot's. A procedure with two paths, a cursorless crawl and a windowed rebuild
whose cursor expires, must come back through the crawl.

- **donor-party-rollup-refresh** (`by 0 15 * * 2` since 2026-10-30 01:10:51Z).
  The body picks the windowed FULL rebuild when `LEAST(max(FR.updated_at),
  fr_watermark_horizon()) − donor_party_rollup_watermark` exceeds
  `pipeline_state.donor_party_crawl.full_rebuild_lag_days`. That is **30 on
  prod** (FIX-1249, set 2026-09-30); with the key absent the body uses 14. The
  windowed cycle's cursor is discarded at `c_cycle_max_age` 22 days, which at
  one CALL per Tuesday is three CALLs of ≤ 1500 s each. A cycle that needs more
  never completes. The crawl has no cursor: every slice COMMITs its rows and
  its watermark, and a capped `partial` resumes from the watermark next slot.
- **The lag is measured from the newest FR write, not from now.** A 16-day park
  read 14 d 22:53 at the RETURN, because FR's last write was 10-25 22:51Z.
- **Before a RETURN, read on prod** the dial, the watermark, FR max, the
  horizon, the mode at the dial, and any `donor_party_full_rebuild` cursor.
  FIX-1365's file asserts the dial (30) and the absent cursor and RAISEs
  otherwise. A lag past the dial is a design question: size the cycle or run
  it supervised. Do not raise the dial to dodge it.
- **The hold row stays a hold** (FIX-1311's takeover text) until the catch-up's
  receipt. A 168 h cadence row would read a multi-Tuesday catch-up as stale.
- **dpr-vacuum-analyze** (`dead_tuples > 60% of trigger + floor 7 days`,
  gates `{prod_session}`, no phase_lock; cron jobid 31 parked at the move) rides
  the RETURN. `donor_party_rollup_mv` has scale_factor 0.02 and no threshold
  reloption, so on 2.98 M rows the trigger is 59,553 and the 60 % line 35,732.
  It shares group `rollups` with the crawl, so it never runs beside it. Its
  floor anchors on the cron's last VACUUM (10-28 02:00Z), so it is due Wed
  11-04 02:00Z unless the pct term fires first.
- **Reverts.** `scripts/fix1365-revert-return-donor-party-rollup.sql` (the rule
  back to `at`; no dial was written; the cron stays parked);
  `scripts/fix1366-revert-move-dpr-vacuum.sql` (the rule back to `at`, gates
  `{}`, and the cron RE-ACTIVATED by name; pause first, as its header says).

### Every VACUUM row is dispatched (FIX-1396, cc-267)

The last eight cron vacuums MOVEd at 2026-11-11 01:10:43Z (20261111000000),
fix1366's shape ×8. Every row gates `{prod_session}`, no phase_lock, cap 64,
budget NULL, priority 4; each cron is parked by name, never unscheduled.

| row | rule | group | table · 60 % line at the move |
|---|---|---|---|
| officials-vacuum-analyze (cron 39) | `dead_tuples > 60% of trigger + floor 7 days` | officials | `officials` · 600 (threshold-only trigger 1,000) |
| odr-mv-vacuum-analyze (32) | `… + floor 24 hours` | rollups | `official_donor_rollup_mv` · 19,970 |
| treemap-individuals-vacuum-analyze (33) | `… + floor 24 hours` | rollups | `treemap_individuals_rollup` · 37,529 |
| odt-vacuum-analyze (34) | `… + floor 24 hours` | rollups | `official_donor_totals` · 256 |
| osdr-vacuum-analyze (35) | `… + floor 24 hours` | rollups | `official_small_dollar_rollup` · 256 |
| osar-vacuum-analyze (36) | `… + floor 24 hours` | rollups | `official_sector_affinity_rollup` · 802 |
| odbt-vacuum-analyze (37) | `… + floor 24 hours` | rollups | `official_donor_bracket_totals` · 646 |
| ecs-vacuum-analyze (47) | `… + floor 24 hours` | ec | `entity_connection_stats_mv` · 147,870 |

- **The MV series ran on a clock** twice a day (11:xx / 17:xx), 0.14–1.63 s p50,
  whether or not a refresh had dirtied the table. Now a table under its line is
  not due, and the 24-hour floor keeps the old cadence's bound. Their floors
  first fell due 11-11 17:05–17:20Z.
- **officials autovacuums on its own** (51 runs from the 11-05 restart to 11-11,
  ~8.6 / day). The floor anchors on its newest vacuum of any kind, so autovacuum
  keeps resetting it, and the 600-tuple line is what will usually arm the row.
- **What they wait on.** The six rollups rows queue behind the group's live unit
  and the FIX-1322 one-VACUUM-at-a-time io cap; ecs behind ec-crawl and
  ec-vacuum-analyze; officials is alone in its group. Nothing waits on them.
- **A vacuum that leaves its table over the line re-armed every tick; the
  guard is LIVE on prod since 2026-12-18 06:47:08Z** (FIX-1521, recorded on
  prod 12-19 (cc-438): 11 keys by 05:00Z 12-19, one a `dead_tuples` row with a
  succeeded reap since the push, each `at` its reap's and each `over` false;
  odr's first one-shot on the new text armed on its floor at 04:29Z 12-19, ran
  04:31:00–04:31:01Z, was reaped 04:33:00Z and left 0 dead, and no second odr
  arm followed). Before it, the `pct` term read `n_dead_tup` again in the tick that
  reaps a succeeded VACUUM; still over the line, the row was due at once
  (`→ -00:00:01`). `odr-mv-vacuum-analyze` did
  that 745 times from 19:55Z 12-14 to 04:19Z 12-17: PostgreSQL's index-vacuum
  bypass (under `INDEX_CLEANUP` AUTO a VACUUM skips the index pass when dead line
  pointers sit on under 2 % of the pages; 608 of 32,784 here) with ANALYZE
  counting the pointers it leaves as dead rows. cc-430 measured it on prod
  (BYPASS CONFIRMED): one `VACUUM (VERBOSE, INDEX_CLEANUP ON, ANALYZE)` removed
  27,268 dead item identifiers and left 0 dead. cc-431 reproduced it on a
  scratch table on the clone (`scripts/vacuum-bypass-repro.sql`).
  → `docs/audits/2026-12-16-odr-vacuum-loop.md`. **What cc-431 built and
  cc-435 pushed** (one class-P push of two files, file 1 first, from the
  gate's claim 06:47:08.183Z → 06:47:09.342Z 12-18; head `20261218002000` /
  604; `PIN_LINEAGE` and the pin paragraph moved with it):
  - **`20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql`**,
    `dispatch_one_unit` `af6f430d…` → `e5fa4a40…`. **Who stamps the key:** the
    reap (step 3), on every succeeded reap of a `dead_tuples` row, over or not,
    writes `pipeline_state` `vacuum_left:<job>` = `{at, job, rel, n_dead_tup,
    trigger, pct, line, over, relpages, relallvisible, run_end,
    armed_jobname}`; `at` is the reaped row's own `ticked_at`, `over` is
    `n_dead_tup >= trigger × pct / 100`. A failed run writes nothing. **The
    reap's suffix:** an over reap's reason ends `; left <n> dead, line
    <line>`. **Who reads it:** step 6's `dead_tuples` branch, which HOLDS the
    row while `over` is true and the table's last vacuum (`v_lastvac`) is not
    later than `at`: the `pct` term is off and the row waits for its floor
    (`+ floor 24 hours` / `7 days`), arming on `floor` as a floor arm does. A
    `vacuum_request:<job>` still arms it (`; on request …`). **What releases
    it:** any later vacuum (an autovacuum or a hand VACUUM moves `v_lastvac`
    past `at`); the next dispatched vacuum's reap writes a new key, clean or
    not. A rule with no floor gets `pct` back at `at` + 24 h.
  - **The canary** (`canary-check.ts`, `canary-vacuum-left.ts`) reads every
    `vacuum_left:%` key joined to `pg_stat_user_tables` and raises
    `vacuum_left:<table>` at tier **report** for a key that is over with no
    vacuum of any kind since `at`: `<table>: <n> dead after its vacuum at <at>,
    line <line>, trigger <trigger>; <allvisible>/<pages> all-visible`. No key
    over, no condition. The first key was fr's, 07:53Z 12-18; the canary's
    10:51Z 12-18 run logged `vacuum left: 6 key(s), 0 over its line`, and its
    05:00Z 12-19 run read 11.
  - **`20261218002000_fix1521_2_odr_row_index_cleanup_on.sql`**: odr's
    `unit_call` → `VACUUM (ANALYZE, INDEX_CLEANUP ON)
    public.official_donor_rollup_mv;`, one row matched on its old text. That
    row alone, because it is the one that looped and the one cc-430 measured;
    `treemap_individuals_rollup` and `votes` show the same signature under
    their lines and keep `VACUUM (ANALYZE)`. `check:job-registry`'s `BARE_RE`
    admits the form (it reads a row's `unit_call` from its seed fence only).
  - **Reverts, in this order:** `scripts/fix1521-revert-odr-row.sql`, then
    `scripts/fix1521-revert-dispatch-one-unit.sql` (→ `af6f430d…`, every
    `vacuum_left:%` key deleted and counted). Each header carries its
    `db-query --prod --call --yes-i-mean-prod --timeout 30s --file` line.
  - **The first ticks, as read** (cc-435, `scripts/fix1521-read-push.sql`):
    at 06:47:14Z the six pins with `e5fa4a40…`, odr's new text, no key; by
    06:58:20Z five ticks on the new body (06:49 → 06:57Z), each `nothing_due`,
    no `error`, no reap, so no key yet. odr's 04:23Z floor arm had run on the
    old body before the push (04:25:00–04:25:01Z, reaped 04:27:00Z, 0 dead
    after), so its next arm is its floor's, 04:27Z 12-19, the first on the new
    text. The first stamp is owed to the first succeeded reap of a
    `dead_tuples` one-shot (fr's floor, 07:47Z 12-18, the soonest).
- **The first two days (cc-271, 11-11 and 11-12).** All eight armed and reaped
  `succeeded: VACUUM` on both days.
  - The seven daily rows ran 17:07 → 17:43Z, one at a time on the io cap: 0.16
    to 4.70 s, ecs the longest at 4.07 / 4.70 s.
  - **officials armed once a day, inside the nightly** (11-11 21:09Z, 11-12
    21:07Z). It armed on the 600-dead line, not the floor, and ran 1.23 / 1.12 s.
    `autovacuum_count` rose 51 → 56; on 11-12 an autovacuum ran 26 s before the
    dispatched VACUUM.
  - fr (03:23Z), ec (11:05Z) and entity-tags (21:25Z) each armed on its own
    tick both days. None was held by one of the eight.
- **The unguarded pg_cron set is now non-VACUUM only:** the probes, the
  watchdogs, the dispatcher tick, the two retentions and platform-counts-daily.
  R1b (FIX-1309, `cron_job_budget` → VIEW and `cron.unschedule`) is the
  cutover's one remaining step.
- **Revert:** `scripts/fix1396-revert-move-officials-mv-vacuums.sql` (the eight
  rows back to their `at` text, gates `{}`, the crons re-activated by name; pause
  first).

### A multi-row RETURN in one exclusion group runs as a chain (FIX-1368 / 1369 / 1370)

Rows that share an `exclusion_group` never run together, so one push can
return several of them. The tick arms them one at a time, by `(priority, ttd,
job)`, and each waits for the previous one's reap. cc-256 returned three
`rollups` rows in one class-P push at 2026-10-31 00:18:50Z. All three were
DUE, and all three were terminal 30 min later:

| row | rule | armed | ran | terminal |
|---|---|---|---|---|
| agency-staffing-rollup-refresh | `by 5 0 * * 2` | 00:19:00Z (ttd −4 d 00:14) | 00:21:00–00:22:10Z | complete, mode full, 136 agencies, 71 s |
| treemap-individuals-global-refresh | `by 0 14 * * 2` | 00:23:01Z, 1 s after agency's reap | 00:25:00–00:41:26Z | complete, 64 chunks, 986 s, 3,071 rows |
| group-donor-rollup-refresh | `by 10 3 * * 3` | 00:45:00Z, after fe-crawl (priority 2) took 00:43Z | 00:47:00–00:48:42Z | complete, 581 cohorts, 103 s |

- **The `excluded` rows are the serialization receipt.** At the first arm
  the other two read `queued (<job>)`. While a link runs, every tick reads
  `live (<running>)` plus `group busy: rollups (<waiting>)` for each row still
  waiting. Quote one per row.
- **A unit that writes no running row is still live.** Neither
  `refresh_agency_staffing_rollup` nor `run_group_donor_rollup_refresh`
  writes a `running` row (they write only their terminal row). Step 5's
  census reads the dispatcher's own state: every `armed` `dispatch_log` row
  with no `reaped` / `missed` row is a unit (`20261029000000` :541-548,
  :562-563), and so is a client backend whose query CALLs the row's routine
  (:570-577). The group of every live unit is busy (:603-606). So "no running
  row" is not "not live", and a `data_sync_log` read cannot tell you a unit
  is idle: read `cron.job_run_details` for the `disp-<job>-<epoch>` one-shot,
  or the tick's own `live (…)` entry.
- **A higher-priority row in another group can cut in.** At 00:43Z the
  treemap reap freed `rollups`, but fe-crawl (priority 2, group `fe-totals`)
  was due and won the pick. group-donor read `queued` and armed on the next
  tick beside it (1 live of `max_concurrent_units` 2).
- **Box over the chain** (`box_health_mem`, 60 s samples): MemAvailable low
  292 MB (00:32:47Z, mid-sweep), swap peak 493 MB. The 128-cap agency row needs
  ≥ 278 MB at its arm; the 64-cap rows need ≥ 214.
- **Reverts**, one per row, each the rule back to `at` and nothing else (the
  hold note stays, the cron stays parked): `scripts/fix1368-revert-return-treemap-individuals-global-refresh.sql`,
  `scripts/fix1369-revert-return-agency-staffing-rollup-refresh.sql`,
  `scripts/fix1370-revert-return-group-donor-rollup-refresh.sql`. Pause first if
  that row's one-shot is armed, as each header says.

### An atomic unit under a `by` row: what a budget cancel does, and the ladder (FIX-1371)

cc-257 returned the last parked weekly, `contract-flow-rollups-refresh`, as
`by 0 14 * * 4` (group `mvs`, cap 64, budget 9000). Its body,
`refresh_contract_flow_rollups()`, is ATOMIC. It was `c699dc7d…` (FIX-1295 M3)
and has been `e19b470b…` (FIX-1384, `20261116000000`) since 2026-11-14
23:51:00Z. A `running` row is COMMITted first. Then ONE sub-block replaces
`contract_flow_stage` (since FIX-1384), rebuilds `contract_recipient_rollup` and
`contract_agency_sector_rollup`, and flips `contract_flow_rollups_state`. The first dispatched run armed 2026-11-01
00:19:00Z (ttd −2 d 10:19), ran 00:21:00–01:07:32Z and closed `complete`,
500 / 1,201 rows, in 2,791.6 s. That is 1.47× the 256MB era's 1,904 s, and
fe-crawl co-ran 00:43–00:49Z. MemAvailable low was 242 MB, swap peak 547 MB.
It reaped `succeeded: CALL`, 2,791,654 ms.

- **A budget cancel loses the run, never the data.** The one-shot's
  `cron_job_budget` row (9000 s) and the `*/2` watchdog cancel the backend;
  the sub-block's `EXCEPTION WHEN query_canceled` rolls both tables back as
  they were and closes the running row `failed`, with `canceled true`,
  `stage_in_flight` and `elapsed_seconds`.
- **The body swallows the cancel, so the outcome is the `data_sync_log` row.**
  After the cancel the procedure RETURNs normally: `cron.job_run_details` reads
  `succeeded` and so does the reap (`succeeded: CALL unit_ms …`). Only an
  ERROR re-RAISEs and reaps `failed: …`. Read the terminal `data_sync_log` row,
  not the reap text, to know how the run ended.
- **The I6 ladder re-arms it anyway.** For a row with a pipeline, every
  `reaped` row armed after the pipeline's last `complete|partial` counts,
  whatever its text. A DUE, unwindowed `by` row that did not complete re-arms
  at reap + `rearm_cooldown_seconds` (1800 s), then + 3600 s, + 7200 s … capped
  at 24 h. Each attempt is one full pass over the contract FR rows. The tick reads
  `cooldown: <job> (n non-advancing reap(s), last '<reap text>' at …; re-arm
  at …)`. `dispatcher-r10` seeds this on the clone.
- **In a supervised session the operator is the brake.** A `failed` row means
  STOP: run `scripts/fix1371-revert-return-contract-flow-rollups-refresh.sql`
  through `db-query --prod --call --yes-i-mean-prod --file` (pause first if
  the one-shot is armed, as its header says). There is no second attempt that
  night. Unattended, the ladder is the net. `job_registry.by_window_minutes`
  is the one-UPDATE dial that bounds the retries to a window after the slot.
  It is NOT written: it is a decision for after a Thursday that misbehaves,
  and a window lapses the slot when the box is busy all through it (rule 391).
- **The in-body START gate is redundant under the tick.**
  `box_backoff_gate('contract-flow-rollups-refresh', 1800)` runs before the
  advisory lock. Under a dispatched one-shot the tick has already admitted the
  box (`box_is_saturated` plus the memory rungs), so the gate returns `clear`
  at once and the running row carries no `gate` key (none on the first
dispatched run). A wait would sit
  inside the budget (1,800 + the 5,891 s max = 7,691 < 9,000). FIX-1384 kept
  it unedited (D7); removing it would be a body change of its own.
- **Progress has no cursor.** The stage is a plpgsql variable, so the only
  live view is `pg_stat_activity` for the CALL (`IO/DataFileRead` /
  `DataFilePrefetch` on the FR scan) and `box_health_mem`.
- **The one-pass stage (FIX-1384, cc-280).** The body reads the contract rows
  ONCE. One `INSERT … SELECT` fills `public.contract_flow_stage`, one row per
  (from, to, NAICS code) with `SUM(amount_cents)` and `COUNT(*)`; it held
  163,501 rows on the clone and 203,314 on prod (read 6). Both rollups are
  derived from it, and `EXCEPT` both ways proves the outputs unchanged. The
  stage is LOGGED, RLS on, service_role DML only, and only this body writes
  it. Before the pass the body reads `source_fingerprint`:
  `ec_arm_source_fingerprint('rebuild_entity_connections_contracts')`, the
  contract + grant rows' `n=<count>;t=<max(updated_at)>`. That read is ~53 s on
  prod. After the pass it ANALYZEs the stage and folds an order-independent
  `stage_checksum` (count, both sums, Σ 64-bit row hashes).
- **What a run records.** The state gains `staged`, `source_fingerprint` and
  `stage_checksum`. The `complete` row gains `staged`, `source_fingerprint` and
  `stage_seconds` = `{stage, recipients, agency_sectors}`, the three walls
  from `clock_timestamp()` deltas. `stage` includes the fingerprint read. Two
  runs with one fingerprint and one checksum are what a future skip would
  stand on; nothing skips today (D4).
- **The stage has no vacuum row.** A procedure cannot VACUUM. Each run DELETEs
  the whole stage (~203 k rows on prod). Prod's autovacuum is at the defaults
  (0.2 × reltuples + 50 ≈ 40.7 k), so it takes the stage after every run.
- **Revert:** `scripts/fix1384-revert-contract-flow-one-pass.sql` puts back the
  M3 body verbatim, through `db-query --call --file`. It leaves
  `contract_flow_stage` in place; M3 never reads it.

### The monthly sweeps under `by` rows: a swallowed cancel closes `partial`, an ADVANCING row (FIX-1374)

`20261102000000_fix1374_return_five_monthly_sweeps.sql` (cc-258) returns the
five monthly orphan sweeps as `by <their cron slot>`:
`donation-edge-orphan-sweep` `30 11 1 * *` and
`entity-connection-stats-orphan-sweep` `30 13 1 * *` (group `ec`),
`financial-entity-totals-reconcile` `0 12 1 * *` (`fe-totals`),
`donor-rollup-orphan-sweep` `30 12 1 * *` and `donor-party-rollup-orphan-sweep`
`0 13 1 * *` (`rollups`). Priority 5, cap 64, **`budget_seconds` NULL**. The
prod push was held on 2026-11-02 (below) and landed on 2026-11-07 at
01:05:51Z (cc-263). The first dispatched chain closed five `complete` in 20
minutes (first arm 01:07:00Z, last reap 01:27:01Z):

| sweep | wall s (10-01, 256MB) | band | deleted / zeroed |
|---|---|---|---|
| donation-edge | 99.6 (135.5) | 0–204 | 0 |
| fe-totals | **583.5** (155.3) | 0–234, **above: 3.76×**, FIX-1385 | 0 |
| donor-rollup | 146.0 (103.4) | 0–156 | 0 |
| donor-party | 200.6 (290.4) | 0–436 | 0 |
| ecs | 67.4 (92.8) | 0–140 | 0 |

fe-totals co-ran the other three on the chain, which the 30-minute cron slots
never allowed, so its ratio is confounded. Its Dec 1 12:00Z slot runs alone.

- **The cancel path is the opposite of contract-flow's.** Each body (FIX-1295
  M3: 64MB + parallel 0 in-body, no START gate) COMMITs a `running` row, then
  runs ONE sub-block (fe-totals: three, A/B/C, each its own COMMIT). `WHEN
  query_canceled` rolls the statement back (nothing half-deleted) and closes
  the row **`partial`**, `canceled true`, `cancel_detail`, `elapsed_seconds`;
  the procedure RETURNs, so the cron run and the reap read `succeeded`.
  `partial` is ADVANCING: it is the pick's anchor and it ends the I6 ladder,
  so **a cancelled sweep satisfies its slot until the next 1st** — no re-arm,
  no `cooldown:` row. (contract-flow's cancel closes `failed`, non-advancing,
  and the ladder re-arms it.) `WHEN OTHERS` closes the row `failed`, and the
  procedure still RETURNs; `failed` is non-advancing, so an error re-arms at
  reap + 1800 s. `dispatcher-r11` seeds both side by side on the clone.
- **So never cancel a slow sweep to retry it.** The cancel ends the month's
  attempt. A NULL budget arms NO `cron_job_budget` row (`dispatch_one_unit`:
  `IF v_pick_budget IS NOT NULL`), so the only cancel is the `postgres` role's
  3 h `statement_timeout`, per statement. If a sweep ever needs a bound,
  `budget_seconds` is the one-UPDATE dial; it is not written.
- **The chain the tick builds** (`dispatcher-r11`, the clone at prod's dials,
  MemAvailable 450): tick 1 arms donation-edge (the most negative ttd) with
  the other four `queued (…)`; tick 2 arms fe-totals beside it (`live
  (donation-edge…)`, `group busy: ec (entity-connection-stats…)`); tick 3
  reads `units: 2 live of 2` for the two rollups rows and **`group busy: ec`
  for ecs — `group busy` outranks `units` (first reason wins)**; after
  donation-edge's reap the next tick arms donor-rollup ahead of ecs (ttd
  order). The crawls (priority 2) cut in whenever due.
- **Reading the walls.** The bands (bands.json, n=1, the 10-01 256MB walls ×
  1.5: 204 / 234 / 156 / 436 / 140 s) are R5's bar for the M3 step; the first
  dispatched walls are FIX-1295's sweep receipts. Every pre-M3 body set 256MB
  in-body. On the clone the five run in seconds; that is not prod's cost.
- **Why the 11-02 push was held, until 11-07.** Prod stalled twice before it: 03:54–04:27Z
  and again from 05:01Z. pg_cron logged `job startup timeout` every minute,
  load1 reached 19–31, and the front door's 5xx count rose to 118 in the
  04:00Z bucket, while MemAvailable stayed 245–570 MB and swap ≤ 620 MB. So it
  was an IO stall, not the swap-ceiling wedge (playbook C1: sustained IO
  drains Pro Micro's burst credits). Each began minutes after a modest unit
  started (`platform-counts-daily` + an ec-crawl unit; then
  `donor-rollup-refresh`). The dispatcher skipped correctly (`box: stale` /
  `box: fork_failures`), but it cannot stop a sweep already running. Push the
  file on a box that has stayed clear for hours, not minutes.
- **A backgrounded gate loop outlives the agent's task stop.** On Windows,
  stopping the harness task that ran `session:wait-for-gate:prod … --then
  "node ../../scripts/db-push-prod.mjs …"` left the node tree alive, and it
  kept polling, ready to push at its first `ok=true`. Find the
  `wait-for-gate` node process by its command line and `taskkill /T /F` its
  pnpm root, then confirm the next poll line never appears.
- **Revert**: `scripts/fix1374-revert-return-five-monthly-sweeps.sql` through
  `db-query --prod --call --yes-i-mean-prod --file` (pause first if a `disp-`
  one-shot of any of the five is armed). The five rules back to `at`, nothing
  else.
- **Bands for dispatched rows** come from the census in
  `docs/receipts/README.md` §"Dispatched jobs: the bands census (FIX-1373)":
  ≥ 3 reaped `succeeded` walls since 10-14 → `[0, ceil(1.5 × max)]`.

### The reap closes a failed unit's `running` row (FIX-1421, cc-292)

Step 5 of the tick counts any `data_sync_log` row `status = 'running'` younger
than 6 h (`c_running_win`) as a live unit of every registry job on its
pipeline. A unit whose own terminal UPDATE never ran leaves such a row behind.
On 11-16 that kept `live (ec-crawl)` holding the crawl and group ec from
12:57Z to ~18:25Z with nothing running, until the nightly's
`reap_stale_sync_log` closed it at 21:05:57Z. Why that unit's own handler
missed is FIX-1425: two watchdogs cancelled one backend in one call, and the
second cancel landed inside the `query_canceled` handler.

**One cancel per backend per 300 s (FIX-1425, cc-335; `20261202000000`, prod
2026-12-01 04:42:14Z).** The same call did it again on 11-23 (runid 268985,
window 1). Both runs failed `line 474 at assignment`, the first statement in
the handler. From this file the two enforcers defer to each other.
`enforce_ec_window_budget()` sends no cancel to a pid that
`enforce_cron_job_budgets()` signalled inside the last 300 s. It writes ONE
`ec_window_budget_action` row for the window, `outcome =
'deferred_sibling_cancel'`, `signaled = false`, and returns `action: none`
naming the runid. The job loop skips a run whose pid carries a `canceled`
window row inside the grace, for a window that run started. It writes no
`cron_job_budget_action` row, so it cancels as before once the grace passes,
and it names the run in the payload's `deferred` array. Read a
`deferred_sibling_cancel` row as "the job-level cancel already landed", never
as a cancellation. Nothing outside SQL reads `ec_window_budget_action`.
Revert: `scripts/fix1425-revert-one-cancel-per-backend.sql` (fix1101's two
bodies; its header carries the gated one-line command). The two live callers
(pg_cron jobid 44 and the Vercel route, both */2) still run in separate
transactions, so they are not serialised against each other.

From `20261119000000` (pin `142869d4f55f8eae73c7dd49ceae4b7a`, prod 2026-11-18 04:13:03Z) the tick's reap
closes them itself. When a one-shot's cron run ended **`failed`** and its
registry row has a `pipeline`, that pipeline's rows still `running` whose
`started_at` falls inside the run (`job_run_details.start_time` …
`end_time`) are closed in the same tick:

| column | value |
|---|---|
| `status` | `reaped` (the reaper's word) |
| `completed_at` | the run's `end_time` — the true end, never `now()` |
| `error_message` | `reaped_orphan — the unit's cron run ended failed: <the run's message, 200 chars>` |
| `metadata` | `+ reaped: true, reaped_at, reaped_by: 'dispatch_one_unit', armed_jobname` |

- **The reap row says it.** Its `reason` ends `; closed N running row(s)`.
  Find them with `SELECT * FROM dispatch_log WHERE decision = 'reaped' AND
  reason LIKE '%; closed %'`, and the rows with `metadata->>'reaped_by' =
  'dispatch_one_unit'`. A row with `reaped_by` absent was closed by the
  nightly's `reap_stale_sync_log` instead.
- **What it never touches:** a `succeeded` run's rows, a row that started
  before the run, another pipeline's rows, a pipeline-less job's run. Like the
  reaper's `reaped` rows, a closed row is non-advancing: the `stale_after` /
  `by` anchor reads `complete | partial` only, so the job re-arms on its own
  rule, and the failed reap counts toward the I6 cooldown as before.
- **Revert:** `scripts/fix1421-revert-reap-close.sql` (FIX-1361's body
  `d6a9073b…` verbatim; pause first, per its header). Rows already closed stay
  closed.

**Three events that have not happened yet are read every night (cc-494).** The
receipts' section 9 prints one line for the last 24 h: two budgets due on one
backend (FIX-1425), an IO hold read from a stale mirror (FIX-1392), and a reap that
closed a failed unit's rows (FIX-1421). They were a weekly hand read until
2026-12-26. For a longer span, run
`scripts/fix1425-fix1392-fix1421-read-events.sql` with its two instants set; both use
the same statement.

### ec-crawl rests 25 minutes after a unit (FIX-1423, cc-292)

**Since cc-360 (prod 2026-12-05 01:12:22Z) the 25 minutes is the pace's
ceiling, not the rule.** `ec-crawl`'s rule reads `stale_after 4 minutes`
(FIX-1484 file 3, `20261203004000`), and each unit writes its own rest,
10 × its wall between 4 and 25 minutes (`ec_crawl.pace_max_minutes` 25):
§The crawl's pace, below. `scripts/fix1484-revert-pace.sql` puts the rule back
on 25 minutes. What follows is FIX-1423 as cc-292 landed it.

`ec-crawl`'s registry rule was `stale_after 25 minutes` from `20261119001000` (prod 2026-11-18 04:13:03Z)
(it was 10; fe-crawl's value). After a Sunday landing each ecs window reads
~8.8 GB at the volume's ~3,000 IOPS burst; the Micro sustains 500 IOPS and
refills the burst budget only below that. A 10-minute rest re-armed the crawl
before the refill. Three Mondays got worse under the io: rung's holds (Disk IO
consumed 88 % / 96 %, 270 / 306 / 414 startup timeouts).

- **What it moves:** a multi-unit cycle's wall. cc-292's projection, holds kept
  as an upper bound: 11-16's 32-unit pass 23.1 h (5.5 h of it FIX-1421's
  orphan) → ~24.8 h, or ~16 h if pacing removes the holds; a quiet 35-unit cycle
  9.4 h → ~17.7 h. 1-unit cycles are paced by `ec_crawl.min_cycle_interval_minutes`
  (360) and do not move.
- **The nearest threshold:** the canary's rollup freshness on
  `entity_connections_rebuild` (`cadence_hours 24` → report at 36 h without a
  `complete` row, escalate 60 h). The post-landing pass at the bound reads
  ~32.5 h. Nothing else reads the crawl's cadence.
- **Revert:** `scripts/fix1423-revert-ec-crawl-cadence.sql` (the row back to
  10, matched on 25; no pause needed). One UPDATE either way; no other dial
  moved with it (`max_concurrent_units` 2, `io_samples` 2).

### The crawl's pace (FIX-1484, FIX-1367, cc-357, cc-362, cc-360)

**Live on prod since 2026-12-05 01:12:22Z (cc-360), and on the clone.** cc-357
built three files and held them in `supabase/held/`; cc-362 rebuilt files 1 and 2
on the live bodies with `written`, the crawl's vacuum request and FIX-1367's
routine map, and gave file 3 its fifth key. cc-360 moved them into
`supabase/migrations/` (SQL unchanged below the header) and pushed them as one
class-P push, in order:
`20261203002000_fix1484_1_dispatch_one_unit_vacuum_request_fix1367.sql` (dispatch_one_unit
`d0f5bf5b…` → `af6f430d…`), `20261203003000_fix1484_2_crawl_bodies_waiver_pace_one_probe.sql`
(crawl_gate `9c1c1efb…` → `449f0739…`, run_entity_connections_rebuild `3315486c…` →
`c7d7bacc…`) and `20261203004000_fix1484_3_crawl_dials_on.sql` (data; refuses unless the three
new bodies are live). cc-357's interim bodies (`43a69b36…`, `d8e7609d…`) were
live only in its clone rehearsal; no guard accepts them. Before the push a pass
after a landing took ~30 h for ~21 min of work: a 6 h rest after every close, a
25-minute rest after every unit, and a count of `entity_connections` before
every stats window (cc-334, cc-356).

- **The push** (cc-360): the gate waited 01:05:18 → 01:12:18Z (420 s, held by
  `d:cron-job-budget-watchdog`), claimed 01:12:22.314 → 01:12:23.652Z; the three
  read-backs ok; prod head `20261203004000` / 590. It landed between cycles: the
  last close (the old body's) was 21:21:09Z 12-04 with `next_due_at` 03:21:09Z
  12-05, so the first unit on the new body is the 6 h rest's end. The first ticks
  after it (01:13–01:21Z): fe-crawl `armed` and `reaped succeeded: CALL` on the
  new `crawl_gate`, four `nothing_due`, no `error`; `get_ec_crawl_health`'s config
  shows the five keys. A revert runs in the order below, pace → dials → bodies →
  dispatcher; the pace alone is one command.
- **A swap mid-pass** (cc-360 read 2): the old body's stats progress row already
  carries `fp`, so a new body that lands inside a stats pass the old one began
  resumes it without a probe, skipping no window and re-running none. The
  accumulator starts at 0 at the first new-body CALL (the old body's writes are
  not counted), and the old body's last unit wrote no `next_due_at`, so the first
  new-body unit can come 4 minutes after it rather than 25.
- **The first units (cc-364)**, read with `scripts/fix1484-read-first-units.sql`
  (03:58Z and 04:08Z 12-05):
  - The old rest ended 03:21:09Z, 9 s after the 03:21:00 tick, so the arm came
    at 03:23:01 (`stale_after 4 minutes → -00:01:50`) and the first unit at
    03:25:00. It opened the cycle: the donations windows had nothing to take,
    the votes arm wrote 952 ins / 89 del / 0 upd (`rows` 952), and two arms
    gated. The second unit ran oversight (8.7 s, `0 / 0 / 0`), gated six arms
    and ended with stats window 1 next and the accumulator at 1,041 (= 952 +
    89), under 10,000, so no request. Every later unit is one stats window,
    10–15 s, `0 / 0 / 0`. Gated marks carry no `written`, as built.
  - Six units by 04:08Z, every one `partial` (unit cap) with a `next_due_at`; each
    rest is `next_due_at − completed_at` = 240.000 s, the formula exactly
    (walls 9–19 s, so 10 × wall is under the 4-minute floor). No `error`, no
    `skipped` tick since the push.
  - **Units start 8 minutes apart, every time, not 5–8.** A one-shot starts on
    an odd minute S; its rest ends at S + 4 min + its wall, just past the S + 4
    tick, so the S + 6 tick arms it for S + 8. Reap-to-arm is 4 minutes (p50).
    A 16-window stats pass therefore takes ~2 h, not ~1.1 h, and a cycle with
    its two arm units ~2.3 h: the first opened 03:25:00Z and, at that pace,
    closes about 05:41Z, against 8.6 h for the old body's last cycle; then the
    6 h rest. A shorter gap needs both 4-minute floors lower
    (`pace_min_minutes` and the rule); the factor does not reach it.
  - fe-crawl beside it: its `stale_after 25 minutes` arms every 30 minutes
    (01:17 → 03:47Z units, 0 s each, `complete`); no ec and fe unit were live
    together; neither crawl's `skips` counter has moved since 11-24 (no
    `peer_due`, `peer_running` or `cycle_cooldown` skip since the push). Of
    the 47 minutes 03:21–04:08Z an ec unit was live in 6, for 79 s (~3 % of
    the seconds).
  - The box since the push (the ring): load1 ≤ 0.84, `io_time_pct` ≤ 11.1 (no
    sample ≥ 90), swap ≤ 612 MB; the swap-in peaks sit at :02 / :32
    (FIX-1411's slots), not on the units.
- **The first pass after a landing (cc-366)**, Saturday 12-05's, read with
  `scripts/fix1484-read-pass.sql` and `scripts/fix1444-read-landing-hold.sql`
  (window `2026-12-05T20:00:00Z` → `2026-12-06T20:20:00Z`, read 18:50Z 12-06).
  It read as built; no revert ran.
  - **The hold:** nightly armed 21:01:00Z, first phase 21:05:57Z, first
    `hold: landing` 21:37:00Z (provisional), reap 22:47:00Z (wall 5,969 s),
    `landing_until` 03:45:26Z, ramp to 04:45:26Z; 0 arms inside; no restart.
  - **Where the crawl stood:** cycle 2 closed 15:17:11Z, so its rest ended
    21:17:11Z, inside the nightly. Units at 21:21 and 21:35Z each ran donations
    window 1 with 0 rows, against a fresh target each time (20:21:00 and
    20:35:00Z: the watermark horizon, `now()` − 1 h). **A donations window
    with nothing banked re-plans its target on the next unit.** So the first
    unit after the hold (03:49:00Z, armed 03:47:02 `stale_after 4 minutes →
    -06:07:59; ramp until …`) re-ran window 1 against 21:13:59Z, which is the
    landing.
  - **The waiver: NOT EXERCISED.** The cycle open at the hold had banked
    nothing, so it took the landing whole. Its close found nothing waiting,
    and `cooldown_waived_close` was never written. Closes with no
    `next_due_at`: 0.
  - **Each donations window's `cycle_started_at` is its own unit's start.**
    The cycle's id sticks only from the unit that finishes window 16
    (07:19:00Z here). So a read that groups by `cycle_started_at` shows each
    window as a one-unit "cycle". The accumulator is not reset by that: it
    runs from close to close (1,160,960 at the stamp = 164 from the windows +
    243 + 676 + 1,159,877).
  - **By arm** (rest = the formula on all 52 non-closing units, 0 off by
    more than 1 s; `written` on every object that ran, none on a gated mark):

    | arm | units | wall s | rest s | Σ rows | written ins / upd / del |
    |---|---:|---|---|---:|---|
    | donations windows 1–16 (03:49 → 07:19Z) | 16 | 0.24–7.04 | 240 | 1,920 | 2 / 162 / 0 |
    | votes (07:27) | 1 | 7.2 | 240 | 242 | 242 / 0 / 1 |
    | cosponsors (07:35; appointments gated) | 1 | 46.7 | **467.394 = 10 × wall** | 102,828 | 676 / 0 / 0 |
    | oversight (07:47; four gated) | 1 | 16.7 | 240 | 0 | 0 / 0 / 0 |
    | external (07:55; investigation gated) | 1 | **1,214.4** | **1,500 (the ceiling)** | 580,168 | 580,168 / 0 / 579,709 |
    | stats windows 1–16 (08:43 → 10:47Z) | 16 | 6.3–16.6 (Σ 172.5; objects Σ 164.9) | 240, then the close | 859 | 0 / 0 / 0 |

    Both branches of the pace are now read on prod: 10 × wall on cosponsors,
    and the 25-minute ceiling on external. External's next unit started
    48 min after it did, inside the 1,800 s budget.
  - **Start to start:** 480 s, except where an arm made at a :13 or :43 tick
    is set 4 minutes out instead of 2 (600 s). Inside the ramp one
    dispatcher unit runs at a time, so ec starts there were 16, 8, 22 and 8
    minutes apart. 05:29 → 06:37Z the crawls yielded (`yield:
    refresh-derived-mvs-daily due …`, then `yield: rule-taggers-daily live`),
    a 74-minute gap. ec and fe were live together once: fe's 0.24 s one-shot
    at 08:09:00Z, during external.
  - **The vacuum on request was stamped and never armed.** External left the
    stats arm next, with the accumulator at 1,160,960 ≥ 10,000, so it stamped
    `vacuum_request:ec-vacuum-analyze` at 08:15:14.59Z.
    - Its 579,709 deletes had already crossed autovacuum's trigger
      (~563,000). The 08:17:01 tick read the job `live (ec-vacuum-analyze)`:
      autovacuum on the table, it appears.
    - Autovacuum finished at 08:18:29Z (analyze 08:18:38Z). The request term
      compares against `last_autovacuum` as well, so by the 08:19:01 tick it
      was consumed without an arm.
    - The table was vacuumed before stats window 1 all the same. Σ16 stats
      read 164.9 s, against 610.8 s on 11-30.
    - The floor stayed phase-locked. It ran 14:35:00Z 12-06 (8.9 s, no `on
      request` suffix), so the next is ~14:35Z 12-07. `relallvisible /
      relpages` = 1.0000 after it.
    - **A request arms only when the cycle writes between 10,000 and
      autovacuum's trigger.** A pass with an ungated external arm (~1.16 M
      writes) crosses autovacuum's trigger first.
  - **The close:** 10:47:10.692Z, with `next_due_at` = close + 360 min
    (21,600.021 s) and the accumulator reset. The next cycle's first unit came
    at 16:51:00Z. That cycle (votes 349 / 0 / 25, every other arm gated, then
    16 stats windows) was at window 15 at the read.
  - **The pass's hours** (the donations target 21:13:59Z → the close,
    **13.55 h**; cc-360's line 14 h, cc-334's old-body pass 29.99 h):

    | span | hours |
    |---|---:|
    | the nightly, target → reap | 1.55 |
    | the hold | 4.97 |
    | the ramp (windows 1–5) | 1.00 |
    | a cycle open at the landing (nothing banked) | 0 |
    | donations windows 6–16, incl. the 06:00Z yield (1.13 h) | 2.56 |
    | the arms (incl. external's 1,500 s rest) | 1.40 |
    | the vacuum (autovacuum, inside that rest) | 0 |
    | stats windows 1–16 | 2.07 |

    `landing_until` → the close is 7.03 h.
  - **Saturday's three cycles:**
    - 03:25:00 → 06:51:07Z: 18 units, 196.0 s.
    - 12:55:00 → 15:17:11Z: 18 units, 227.9 s.
    - 21:21:00Z → 10:47:10Z Sun: 38 units, ~1,479 s. This was the landing's
      cycle, held from 21:37Z to the ramp.
  - **The nets:**
    - 0 startup timeouts in the window (3,503 runs read).
    - No `box:` skip or hold after `landing_until`. The six `box:
      io_saturated` skips were all 21:23–21:41Z, during the landing.
    - No strike and no `hold: stall`. No `error` tick.
    - The worst edge bucket was 7 / 315 (2.2 %) at 09:00Z.
    - The ring: 0 samples at `io_time` ≥ 90 % with all-disk ≤ 12 MB/s.
      The landing read 118.9 GB over 100 min (19.8 MB/s), against 11-28's
      120.2 GB / 22.3 MB/s. The hold read 2.6 MB/s.
- **The pass after Sunday's landing (cc-372)**, Sunday 12-06's, read with the
  same two files (window `2026-12-06T20:00:00Z` → `2026-12-07T20:20:00Z`, read
  01:58Z 12-08). P2 now groups a pass close to close, and P3 prints each unit's
  reap-to-arm. No revert ran. **FIX-1484 was not recorded:** Σ16 stats read
  341.1 s against the 200 s bar (below). FIX-1441 was recorded.
  - **The hold, beside Saturday's:**
    - The nightly armed 21:01:00Z. Its first phase started 21:05:49.9Z
      (fec, 7,439.8 s).
    - The first `hold: landing` came at 21:37:00Z, 70.5 s past the 30th
      minute.
    - The reap came at 23:21:00Z, wall **8,088 s** (Saturday: 5,969 s).
    - `landing_until` 06:05:24Z Mon, so the hold was **6.74 h** (Saturday:
      4.97 h). The ramp ran to 07:05:24Z.
    - 0 arms inside the hold, and no restart.
  - **The crawl at the nightly:** resting. The 16:51Z cycle closed 19:03:09Z
    with `next_due_at` 01:03:09Z, inside the hold. There was no pre-hold
    donations unit.
    - The ramp held the 06:00Z daily jobs one at a time: donor-rollup-refresh
      took 1,917 s, then rule-taggers-daily, then fe-crawl. ec read `yield`
      06:07–07:01Z.
    - So the first ec arm came just after the ramp: 07:07:01.79Z,
      `stale_after 4 minutes → -06:03:51`, with no ramp suffix.
    - Its unit (07:09:00Z) ran donations window 1 against 22:57:42.97Z, the
      landing's last FR row.
  - **By arm.** Rest = formula on all 32 non-closing units, each off by 0.000 s:

    | arm | units | wall s | rest s | Σ rows | written ins / upd / del |
    |---|---:|---|---|---:|---|
    | donations windows 1–16 (07:09 → 09:49Z) | 16 | 33.3–84.9 (Σ 662.6) | **332.9–849.0 = 10 × wall** | 443,157 | 25,359 / 38,269 / 0 |
    | votes, every other arm gated incl. external (09:59) | 1 | **167.75** (objects 4.4 s; the stats probe 163 s) | **1,500 (the ceiling)** | 85 | 85 / 0 / 0 |
    | stats windows 1–16 (10:31 → 14:35Z) | 16 | 6.5–152.0 (Σ 349.3; objects Σ **341.1**) | 240, two at 403 / 1,500, then the close | 23,915 | 0 / 0 / 0 |

    Saturday's windows were 0.24–7 s and rested the 240 s floor. Sunday's ran
    33–85 s, so the 10 × wall branch carried the whole donations arm.
  - **The vacuum on request armed, the first on prod.**
    - The 09:59 unit left the stats arm next with the accumulator at 63,713
      (between 10,000 and autovacuum's 560,545). It stamped the request at
      10:01:47.95Z.
    - The 10:03:00Z tick armed `ec-vacuum-analyze`: `dead_tuples > 60% of
      trigger + floor 24 hours → -00:00:01; on request 2026-12-07
      10:01:47.952724+00`.
    - The VACUUM ran 100.7 s (`last_vacuum` 10:06:32Z). `relallvisible /
      relpages` reads 1.0000. Stats window 1 started at 10:31Z.
    - Autovacuum did not touch the table (`last_autovacuum` is still 12-06
      08:18Z). The phase moved with the arm, as built.
  - **Two stats probes, by difference.** No key counts them. The 09:59 unit's
    wall is 163.3 s over its objects; that probe ran before the vacuum, over a
    visibility map the windows had cleared. Window 1's unit is 5.4 s over, after
    the vacuum. Every other stats unit is ≤ 0.4 s over.
    - **The pre-vacuum probe is what put that unit on the 1,500 s ceiling.**
  - **Window 8 met the daily backup.**
    - The ec arm came 11:29:02Z, 2 min late, after `units: 2 live of 2`
      (vote-rolls and fe-crawl) at 11:27. That tick read 94.9 % io at
      145.5 MB/s.
    - Stats window 8 (11:31:00Z) took 151.6 s against a median of ~12 s. Its
      object set `backoff_until` 13:33:32Z (102.3 s/krow vs 7.90).
    - The 11:59Z arm ran as a 0.15 s `skipped` row: the body's backoff skip.
      The dispatcher learns a unit's backoff only from a non-advancing reap.
      From 12:03Z the dispatcher itself held ec on `backoff: ec-crawl (unit says
      until …)`; fe-crawl was held on its own `backoff:` from 11:57Z.
    - The next unit came at 13:39:00Z. **The backoff cost ~1.6 h.** The other
      15 windows sum to 189.5 s.
  - **The close:** 14:35:14.45Z, `next_due_at` close + 21,600.075 s, and the
    accumulator reset. The next cycle (20:39 → 22:55:10Z, 17 units) was a quiet
    one.
  - **The hours:** the donations target 22:57:42.97Z → the close is
    **15.63 h** (Saturday 13.55 h, cc-360's line 14 h, cc-334's old-body pass
    29.99 h). **`landing_until` → the close is 8.50 h**, against the re-stated
    bar of 10 h (Saturday: 7.03 h).

    | span | hours |
    |---|---:|
    | the landing's tail, target → reap | 0.39 |
    | the hold | 6.74 |
    | the ramp (the 06:00Z daily jobs; ec on `yield`) | 1.00 |
    | donations windows 1–16 (from the ramp's end) | 2.74 |
    | the arms (incl. the probe unit's 1,500 s rest) | 0.69 |
    | the vacuum (on request, inside that rest) | 0 |
    | stats windows 1–16 (incl. the backoff, ~1.6 h) | 4.07 |

  - **Starts:** never under 4 min apart (min 479.9 s).
    - 12 gaps were 480 s (stats windows), and 16 were 600 s. Fourteen of
      those follow donations windows, whose 333–423 s rests end past the
      6-minute tick. One follows stats window 1's 403 s rest. One (11:21 →
      11:31) was a 480 s stats gap held 2 min by `units: 2 live of 2`.
    - 08:27 → 08:39 was 720 s: the 08:35 pick took fe-crawl and ec read
      `queued`.
    - No ec arm fell on a :13 or :43 tick, so Saturday's 4-minute-out arm did
      not recur.
    - Reap-to-arm p50 was 360.1 s.
  - **The nets:**
    - 0 startup timeouts (3,695 runs).
    - No `box:` skip, hold or strike after `landing_until`. The one
      `io_saturated` skip was at 23:03Z, inside the landing.
    - No `error` tick.
    - The worst edge bucket was 6 / 296 (2.0 %).
    - The ring: 0 throttle-shaped samples. The landing read 223.0 GB over
      135 min (27.7 MB/s), against 11-29's 219.6 GB / 29.0 MB/s.
    - The swap peak was 758 MB at 11:30:22Z, in the daily backup.
  - **The branches still to read on prod:**
    - **The waiver.** It fires only when a cycle has banked at least one
      donations window when a landing writes FR, i.e. the crawl was inside a
      cycle's donations arm at ~21:05Z. A crawl resting at the nightly, or one
      whose window 1 had banked nothing (Saturday), re-plans onto the landing
      instead.
    - **Autovacuum first.** A pass that writes past autovacuum's trigger
      (~560,000: an ungated external arm, ~1.16 M writes on Saturday) is
      vacuumed by Postgres before the request can arm. Between 10,000 and the
      trigger the request arms, as Sunday's did.
    - **External's ceiling.** It runs only when its fingerprint moved. Sunday's
      was gated, so the ceiling branch ran on the probe unit and stats
      window 8 instead, both under the 1,800 s budget.
  - **Recorded on Craig's ruling of 12-07 (cc-379).** The 200 s bar on the
    sixteen stats windows stood for one thing, the table vacuumed before stats
    window 1, and that read MET, so FIX-1484 is recorded on this pass. A window
    that runs inside the 11:20–11:56Z daily backup is reading the backup's IO,
    not its own: window 8's 151.6 s and its 2 h backoff are the backup's, and
    the other fifteen came to 189.5 s. The backup window is FIX-1492 and the
    pre-vacuum probe (163.3 s in the unit that left the arms) is FIX-1493,
    both for Cowork's time-box design note and a build prompt after it.

- **The dials** (`pipeline_state.ec_crawl`, file 3 sets them; absent = today):
  - `pace_factor` 10 — a crawl unit that does not close its cycle writes
    `metadata.next_due_at` = its `completed_at` + 10 × its wall. **0 or absent:**
    no unit writes one; the crawl re-arms on its bare rule.
  - `pace_min_minutes` 4 / `pace_max_minutes` 25 — the bounds on that rest.
    **Absent:** that bound is off.
  - `waive_cooldown_on_landing` true — a closing unit that finds a landing
    waiting writes no next-due and the next cycle starts after the 4-minute
    floor. **false or absent:** every close rests `min_cycle_interval_minutes`
    (360), as before.
  - `ec-crawl`'s rule `stale_after 25 minutes` → **`stale_after 4 minutes`**:
    the floor under the unit's own rest (the tick reads
    `GREATEST(last + interval, next_due_at)`).
  - `vacuum_request_min_writes` 10000 — the crawl stamps a vacuum request when a
    cycle has written at least this many `entity_connections` rows by the time
    its stats pass is next (see the accumulator below). **0 or absent:** nothing
    accumulates and the crawl stamps no request; a key written by hand is still
    honoured.
- **The waiver key** `ec_crawl.cooldown_waived_close`: the closing unit writes
  its own `completed_at` there when the donation source holds a row the cycle
  did not take — `rebuild_ec_donations_incr_prepare()`'s own target expression,
  `LEAST(COALESCE(MAX(updated_at), horizon), horizon)`, read-only (an index-only
  scan on `financial_relationships_donation_updated_at`), past the cycle's
  target. `crawl_gate` skips `cycle_cooldown` only while that key equals the last
  close it reads and the dial is true; the next close overwrites or outlives it.
  `fe_crawl` has no such key and is unchanged. A landing inside the 1-hour
  watermark lag can open a no-op cycle first: the probe sees the rows, the new
  cycle's target is capped at the horizon, and the cycle after takes them.
- **The request key** `vacuum_request:<job>` = `{requested_at, by,
  cycle_started_at, written}`: `dispatch_one_unit`'s `dead_tuples` branch reads
  it for that row. A `requested_at` after the table's last vacuum (stats or a
  reaped one-shot) and under 6 hours old makes a row that is not otherwise due
  due now, term `request`; the arm's reason ends `; on request <requested_at>`.
  A row already due on its floor or pct keeps that term. The vacuum it arms
  consumes the request. **The phase:** a request arm writes `phase_due_at` NULL,
  as a pct arm does, so the next floor anchors on the requested vacuum + 24 h
  and re-locks there: the daily slot moves to that vacuum's time. **Who stamps
  it: the crawl** (cc-362 E2, the accumulator below), for `ec-vacuum-analyze`;
  a key written by hand is honoured too. A row already due on its pct or floor
  arms on that term without the suffix and its vacuum consumes the request
  all the same (the clone's rehearsal met exactly that: 227,804 dead tuples left
  by the test suite had pct due).
- **`written`** (cc-362 E1) — each unit object in `data_sync_log.metadata.units`
  carries `written: {ins, upd, del}`: the rows its one writing transaction
  inserted, updated and deleted in `entity_connections`. The procedure reads
  `pg_stat_get_xact_tuples_{inserted,updated,deleted}` after the transaction's
  opening COMMIT, before its writer, and again just before its own COMMIT, and
  records the difference. The counts are monotonic within one CALL (an
  in-procedure COMMIT does not reset them; PG 17 flushes the backend's pending
  stats only when it goes idle), so a difference brackets exactly one
  transaction; a new CALL starts from 0. They are **attempted** writes: a
  window or arm that wrote and then rolled back is counted. A stats window
  writes `entity_connection_stats`, so its unit reads `0 / 0 / 0`. Gated,
  parked and skipped marks carry no `written`. `rows` keeps its meaning (the
  set size, never the writes).
- **The accumulator** `pipeline_state.entity_connections_rebuild_written` =
  `{cycle_started_at, written}` (cc-362 E2; only while
  `vacuum_request_min_writes` > 0): each CALL adds its units' `ins + upd + del`.
  The unit that closes a cycle zeroes it. It is not keyed on
  `cycle_started_at`, because a new cycle's donation windows each carry their
  own start until window 16 writes the cursor; the key's `cycle_started_at` is
  the last writer's. A unit that ends with the stats arm next, no stats window
  banked this cycle, and the total at or over the dial upserts
  `vacuum_request:ec-vacuum-analyze` = `{requested_at, by:
  "run_entity_connections_rebuild <log id>", cycle_started_at, written}`,
  NOTICEs `vacuum requested (ec-vacuum-analyze) — N entity_connections writes
  this cycle >= M, the stats pass next`, and zeroes the total. Once a pass: the
  zero keeps a later unit of the same pass from stamping again. It runs in its
  own subtransaction after the pace bookkeeping; a failure is a WARNING and the
  unit stands.
- **One fingerprint probe a pass** (D7): a stats unit whose cycle's progress row
  banks a window takes that row's `fp`; it neither counts `entity_connections`
  nor re-runs the gate. A pass probes twice: in the unit that reaches the stats
  arm and caps before window 1, and in window 1's unit (17 before).
- **FIX-1367:** the census maps a running `data_sync_log` row to the registry row
  whose `anchor_cadence` is its `metadata.cadence` (no cadence, no anchor, or an
  unmatched cadence: every row, as before); file 3 adds
  `refresh-derived-mvs-weekly` to `ec-crawl`'s and `fe-crawl`'s `yield_to`. The
  `routine:` observation (a running statement in `pg_stat_activity`; pg_cron
  runs a unit as a client backend whose query is the row's `unit_call`
  verbatim) maps, where two or more rows name the routine, to the row or rows
  whose own `unit_call` the statement contains (less its trailing semicolon and
  outer whitespace, any case); containing none, to every row as before (cc-362
  E3). A routine one row names maps as before, and so does a routine two of
  whose rows share a `unit_call` (`rebuild-ec-incremental` and `-mon`). So a
  running weekly reads `live (refresh-derived-mvs-weekly)`, the daily
  `group busy: mvs`, and the crawl `yield: refresh-derived-mvs-weekly live`.
- **Reverts, in this order** (each guards, reads back and RAISEs on a miss):
  1. `scripts/fix1484-revert-pace.sql` — **the pace alone, one command:**
     `node scripts/db-query.mjs --prod --call --yes-i-mean-prod --file scripts/fix1484-revert-pace.sql`
     (`pace_factor` 0, `ec-crawl` back to `stale_after 25 minutes`; the waiver,
     `vacuum_request_min_writes` and both `yield_to` arrays stay);
  2. `scripts/fix1484-revert-crawl-dials.sql` — file 3 whole (all five keys),
     with `cooldown_waived_close`, and deletes `entity_connections_rebuild_written`
     and `vacuum_request:ec-vacuum-analyze`;
  3. `scripts/fix1484-revert-crawl-bodies.sql` — both live bodies verbatim; it
     refuses under the 4-minute rule (the old body writes no next-due);
  4. `scripts/fix1484-revert-dispatch-one-unit.sql` — `d0f5bf5b…` verbatim.
- **Rehearsed** on the clone (cc-357 Item 4): 35 units took the clone's 11-16
  backlog to a close; every unit's rest read its formula; a 50-row landing
  planted after a close was refused `cycle_cooldown` (no waiver: the close had
  found nothing), and one planted before a close was taken by the next cycle
  at once. cc-362 Item 4, the rebuilt files with the dial at 40: a quiet cycle
  closed in one CALL (every window at target, every arm gated, the accumulator
  0, no request); a 50-row landing (five donors, windows 1/4/7/10/13) wrote
  10 / 10 / 9 / 10 / 9 updates, each window's `written` equal to its merge
  NOTICE; the accumulator ran 10 → 48, and window 16's unit (it gated every
  arm and capped before stats window 1) stamped the request with `written` 48;
  a rolled-back tick armed `ec-vacuum-analyze` (on pct; with the pct line
  lifted, `… → -00:00:01; on request <requested_at>`); after a hand
  `VACUUM (ANALYZE)` (26.6 s) the tick read `next: ec-vacuum-analyze in
  23:59:59`, consumed.
- **LIVE on prod since 2026-12-10 02:12:42Z: the unit box, the probe after
  the requested vacuum, and the backup blackout (FIX-1493, FIX-1492; built by
  cc-383, pushed by cc-388 as one class-P push).** Two migrations, in this
  order: `20261208002000_fix1493_1_crawl_unit_box_probe_after_vacuum.sql`
  (run_entity_connections_rebuild `c7d7bacc…` →
  `9f795bfc94c13afdf67f2ad624f5b4f8`, the live body plus 117 lines, `proconfig`
  NULL) and `20261208003000_fix1493_2_crawl_box_and_blackout_dials.sql` (data).
  Read back at 02:13:07Z: the body `9f795bfc…`, `crawl_gate` / `dispatch_one_unit`
  / `ec_crawl_record_unit` / `prod_op_gate` unmoved, head `20261208003000` / 594,
  the three keys, the window and both `gates` `{prod_session,blackout}`. With
  file 2's keys absent the new body runs the old body's unit sequence (cc-383
  case (a)).
  - **The box** (`ec_crawl.unit_box_seconds` 60). A unit that enters a window
    arm (the donations windows, the stats windows) having run nothing keeps
    taking that arm's next window while its own elapsed time is under the box.
    - It bounds when the unit may START a window, so a unit is at most the box
      plus one window.
    - It never carries a unit into the next arm. The unit that finishes the
      donations windows meets the generic arm's cap, which is unchanged. A
      unit that ran a generic arm enters the stats arm having run something,
      so it takes no stats window.
    - The rest is unchanged: 10 × the unit's own wall, between 4 and 25 min.
      A burst rests in proportion to its wall, so the duty cycle stays as it
      was.
    - A failure, a cancel, a tripped backoff and the 5 h budget end the unit
      as before.
    - The window watchdog times each donations window from its own published
      start, as it already did for a NULL-mode run.
    - Absent or 0: one window a unit. Negative or not a number: the same, with
      a WARNING.
  - **The deferred probe** (`defer_stats_probe_on_request` true). The unit that
    will stamp the vacuum request caps at the stats arm's entry with no
    fingerprint probe. That is a unit with no stats window banked this cycle
    and the cycle's writes at or over `vacuum_request_min_writes`. E2 stamps
    exactly as before.
    - On 12-07 that probe cost 163.3 s over a visibility map the windows had
      cleared, and it set the 1,500 s ceiling rest. Without it, the unit rests
      the 240 s floor.
    - Below the dial the probe stays: on a quiet cycle it banks the arm and
      closes the cycle.
  - **The wait** (`probe_wait_minutes` 15, same flag). The stats arm caps empty
    while three things hold: the request carries this cycle's
    `cycle_started_at`, it is under 15 minutes old, and `entity_connections`'
    newest `last_vacuum` / `last_autovacuum` is older than it.
    - The wait unit is ~0.02 s with no unit object, and it rests the 240 s
      floor.
    - The tick never writes the key. The vacuum it arms on request consumes it
      by running.
    - While the crawl rests, the tick arms the vacuum. With both due, the
      crawl wins on priority (2 against 4) and the vacuum reads `queued`
      (cc-383 read 3). The wait is what hands the vacuum the next tick.
    - After 15 minutes the unit goes on, vacuumed or not.
  - **The blackout** (FIX-1492): `ec_crawl.blackout` `[{"from": "11:10",
    "to": "12:00"}]`, and `blackout` in both crawls' `gates`.
    - **Why a clock:** no reading tells the tick that the daily backup
      (11:20–11:56Z, an immediate checkpoint first) is about to start. A window
      inside it reads the backup's IO as its own and trips the 2 h backoff
      (12-07: stats window 8, 151.6 s).
    - **Why 11:10:** the tick tests its own instant, and the one-shot fires
      about 2 minutes later. Ten minutes covers an arm at 11:09 plus a unit's
      wall.
    - **Both crawls:** the tick reads `in_blackout('ec_crawl', now)` for any
      row whose `gates` carry `blackout`, so ec_crawl's window holds fe-crawl
      too. `fe_crawl.blackout` stays `[]`.
    - **The unit that opens the window** (armed just before 11:10, fired
      inside it) meets `crawl_gate`'s own blackout check. It writes
      `skips.blackout` + 1 and a NOTICE, and no `data_sync_log` row (only a
      backoff skip writes one). Its one-shot reaps `succeeded` with no
      advancing row, and the next ticks read `gated: blackout` and arm neither
      crawl.
    - **`prod_op_gate` reads the same key** (check c, the operator override
      since FIX-1124 part 2). A supervised prod operation whose span meets
      11:10–12:00Z waits until 12:00Z.
  - **Reverts, in this order** (each guards and reads back), each from the
    PRIMARY checkout:
    1. `node scripts/db-query.mjs --prod --call --yes-i-mean-prod --file scripts/fix1493-revert-dials.sql`:
       the three keys removed, the blackout back to `[]`, both `gates` back to
       `{prod_session}`;
    2. `node scripts/db-query.mjs --prod --call --yes-i-mean-prod --file scripts/fix1493-revert-body.sql`:
       `c7d7bacc…` verbatim. It refuses while any of the three keys is set.

    **The box alone, one command:**
    `node scripts/db-query.mjs --prod --call --yes-i-mean-prod --file scripts/fix1493-revert-box.sql`
    removes `unit_box_seconds`. The deferred probe, the wait and the blackout
    stay.
  - **Readers.**
    - A boxed row carries several window objects in `metadata.units`, as a
      NULL-mode run's always did, plus `unit_box_seconds`. A held row carries
      `stats_hold` (`request` or `wait`).
    - `scripts/fix1484-read-pass.sql` P2 / P3 print rows and windows apart.
    - `get_ec_crawl_health` is unchanged and counts rows. `cycles_last5.units`
      falls with the box for the same windows, and a wait row (no unit
      object) counts as skipped in `firings_7d`.
  - **Rehearsed** on the clone (cc-383 Item 3), real CALLs with
    `vacuum_request_min_writes` at 40. The clone's entity_connections is
    vacuumed and nearly all-visible, so its probe costs about 1 s, not prod's
    163 s.

    | unit | today's shape | boxed |
    |---|---|---|
    | the 50-row landing's donations windows | 16 units | 1 unit (1.05 s), all 16 windows (10 / 10 / 9 / 10 / 9 updates), every arm gated, then the M3 hold: no probe, the request stamped (`written` 48), the accumulator 0, a 240 s rest |
    | the wait | — | 0.02 s, `stats_hold` wait, 240 s rest |
    | the stats pass | 16 units | 1 unit after a hand `VACUUM (ANALYZE)` (2.3 s): the probe (1.0 s over its objects), all 16 windows, the close (close + 21,600 s), the accumulator 0 |

    The restore cycle read the same way. The clone ended as it started (M12):
    the 50 rows md5-identical, `ec_crawl` byte-identical, and the rehearsal's
    89 `data_sync_log` rows and both E2 keys deleted.
  - **The first boxed cycles on prod (cc-389).** Read at 01:35Z 12-11 with
    `scripts/fix1484-read-pass.sql` over 02:12:42Z 12-10 → 01:36Z 12-11.
    There were three passes and 10 rows. Every row carries
    `unit_box_seconds` 60. None failed, none was canceled, and no backoff
    tripped.

    | pass | first unit → close (12-10) | units | windows (don / stats) | Σ wall | span | close's `next_due_at` |
    |---|---|---:|---|---:|---:|---|
    | 1 | 08:03:00 → 08:51:44Z | 5 | 0 / 16 | 236.1 s | 48.7 min | 14:51:44Z |
    | 2 | 14:55:00 → 15:35:24Z | 4 | 0 / 16 | 169.8 s | 40.4 min | 21:35:24Z |
    | 3 | 21:39:00 → 21:39:08Z | 1 | 0 / 0 | 7.8 s | 8 s | 03:39:08Z 12-11 |

    The old body's last cycle (23:47Z 12-09 → 01:59:08Z 12-10) ran 17–18
    units over 2 h 12 min.
    - **Pass 1, unit by unit:** votes (15.5 s, 4,636 written), cosponsors
      with eight arms `(gated)` (52.5 s), stats windows 1–5 (61.1 s), 6–11
      (62.6 s), then 12–16 and the close (44.4 s). The 08:01:00.58Z tick
      armed the first unit, 112.6 s after the 07:59:08Z due. The 07:59 tick
      came 8 s before it.
    - **Rests:** 7 of 7 non-closing units rest at the formula, off by
      0.000 s. Each close rests 21,600 s, the 360-minute cooldown.
    - **One arm a unit:** a boxed stats unit holds consecutive
      `entity_connection_stats_windows` windows and nothing else, and each
      window appears once in its cycle. A generic arm's unit holds that arm
      plus the arms it skipped as `(gated)`: 0 rows, the FIX-1117 objects
      the body has written since cc-238. No donations window ran, because
      nothing has landed since 12-06 (`donations_target_at` 22:57:42Z).
    - **The box overshoots by the window in progress.** The longest unit ran
      68.6 s (15:05Z, seven windows, the seventh started at about 59.8 s),
      8.6 s over the 60. Pass 1's longest ran 62.6 s.
    - **Pass 3** found every arm unchanged, the stats arm too (`(gated)`,
      2.9 s), and closed in one unit.
    - FIX-1493 stays open until its landing pass (after 12-13T16:00Z).
  - **The first landing pass on the box (cc-408).** Saturday 12-12's landing,
    read at 19:37Z 12-13 with `scripts/fix1484-read-pass.sql` and
    `scripts/fix1444-read-landing-hold.sql` over 20:00Z 12-12 → 19:38Z 12-13.
    The nightly reaped at 22:55:00Z (wall 6,508 s, fec 486.2 s), so
    `landing_until` was 04:20:24Z 12-13 and the ramp ran to 05:20:24Z. No
    ec-crawl unit was live when the hold began: the crawl was resting. One pass
    followed, 7 rows. Every row carries `unit_box_seconds` 60. None failed,
    none was canceled, and no backoff tripped.

    | unit (12-13) | arm | wall s | objects s | rest s | rows | written ins / upd / del |
    |---|---|---:|---:|---|---:|---|
    | 04:27:00 | donations windows 1–16 | 3.94 | 2.5 | 240 | 1,646 | 14 / 20 / 0 |
    | 04:39:00 | votes; cosponsors, appointments `(gated)` | 1.69 | 1.1 | 240 | 191 | 191 / 0 / 99 |
    | 05:01:03 | oversight; holds, gifts, contracts, lobbying `(gated)` | 22.37 | 15.5 | 240 | 0 | 0 / 0 / 0 |
    | 05:09:00 | external; investigation `(gated)`; **`stats_hold` `request`** | 1,224.23 | 1,220.7 | 1,500 (the ceiling) | 580,639 | 580,639 / 0 / 580,168 |
    | 06:43:00 | stats windows 1–8, after the probe | 69.28 | 63.2 | 692.8 | 279 | 0 / 0 / 0 |
    | 06:59:00 | stats windows 9–13 | 69.58 | 68.9 | 695.8 | 187 | 0 / 0 / 0 |
    | 07:17:00 | stats windows 14–16, the close | 22.55 | 22.3 | 21,600.1 (the cooldown) | 121 | 0 / 0 / 0 |

    - **The request (M3).** The unit that ran the external arm left the arms
      with `stats_hold` `request`, no stats window object and no probe. Its wall
      is 3.5 s over its objects (12-07's unit: 163.3 s over). The arm's own
      1,220.7 s set the 1,500 s ceiling rest, so the deferred probe saved the
      probe's seconds and not the rest. E2 stamped
      `vacuum_request:ec-vacuum-analyze` at 05:29:24.356Z, `by` that unit
      (`3bf09436…`), this cycle (04:27:00.128Z), `written` 1,161,131.
    - **The vacuum was autovacuum's, as on 12-05.** 1,161,131 writes is over
      autovacuum's own trigger (560,865). The 05:31:12Z tick excluded
      `live (ec-vacuum-analyze)`, which is `pg_stat_progress_vacuum` on
      `entity_connections`. `last_autovacuum` reads 05:32:45.95Z, 201.6 s
      after the stamp. No tick armed `ec-vacuum-analyze` on request.
    - **There was no wait row (M4).** The next unit started at 06:43:00Z, 70
      minutes after the vacuum: the 1,500 s rest ran to 05:54:24Z, then 22
      `yield` ticks (05:55–06:37Z) held the crawl for the 06:00Z daily jobs.
      Window 1's unit carried the probe, 6.1 s over its objects (12-07: 5.4 s).
    - **The hours.** `landing_until` → the close took **2.95 h** (12-06:
      8.50 h; 12-05: 7.03 h). The donations target (21:12:15.87Z 12-12) → the
      close took 10.09 h (12-06: 15.63 h). The first unit → the close took
      2.84 h, Σ wall 1,413.6 s.
    - **Rests:** 6 of 6 non-closing rows sit on the formula, off by 0.000 s.
      The longest window unit ran 69.6 s (five windows), 9.6 s over the box
      because of the window in progress. The close rested 21,600.078 s and
      wrote no `cooldown_waived_close`.
    - A quiet cycle followed, 13:21:00 → 14:11:10Z: 5 rows, 0 / 16 windows,
      192.4 s, 1,161 written. That is under the 10,000 dial, so the probe
      stayed.
    - FIX-1493 closes on this pass (cc-408).
  - **The second landing pass on the box (cc-419).** Sunday 12-13's landing,
    read at 01:15Z 12-15 with `scripts/fix1484-read-pass.sql` (20:00Z 12-13 →
    01:15Z 12-15) and `scripts/fix1444-read-landing-hold.sql` (20:00Z 12-13 →
    21:00Z 12-14, so Monday's nightly is outside it). The nightly reaped at
    23:31:01Z (wall 8,594 s, fec 8,095.4 s), so `landing_until` was 06:40:42Z
    12-14 and the ramp ran to 07:40:42Z. Craig restarted prod inside the hold
    (postmaster 01:31:48Z 12-14, clean). The crawl was resting when the hold
    began: a quiet cycle had closed at 20:40:00Z. One pass followed, 14 rows.
    Every row carries `unit_box_seconds` 60. None failed, none was canceled,
    and no backoff tripped.

    | unit (12-14) | arm | wall s | objects s | rest s | rows | written ins / upd / del |
    |---|---|---:|---:|---|---:|---|
    | 07:13:00 | donations window 1 | 80.81 | 64.8 | 808.1 | 33,139 | 2,463 / 5,511 / 0 |
    | 07:51 → 09:57:00 (7 units) | donations windows 2–15, two a unit | 89.02–105.12 | 88.8–104.6 | 890.2–1,051.2 | 469,980 | 35,033 / 76,958 / 0 |
    | 10:19:00 | donations window 16 | 52.53 | 51.7 | 525.3 | 34,019 | 2,634 / 5,713 / 0 |
    | 10:31:00 | votes | 1.56 | 0.1 | 240 | 0 | 0 / 0 / 0 |
    | 10:39:00 | cosponsors; appointments … investigation `(gated)`; **`stats_hold` `request`** | 47.60 | 47.3 | 476.0 | 103,810 | 1 / 0 / 0 |
    | 10:51:00 | stats windows 1–5, after the probe | 63.50 | 57.5 | 635.0 | 12,159 | 0 / 0 / 0 |
    | 11:05:00 | stats windows 6–14 | 64.16 | 64.0 | 641.6 | 21,939 | 0 / 0 / 0 |
    | 12:05:00 | stats windows 15–16, the close | 17.19 | 16.9 | 21,600.1 (the cooldown) | 4,993 | 0 / 0 / 0 |

    - **The request (M3), below autovacuum's trigger for the first time on
      the box.** The cosponsors unit (`b4137806…`) left the arms with
      `stats_hold` `request` and no probe. Its rest of 476.0 s is 10 × its own
      wall, not the floor. E2 stamped `vacuum_request:ec-vacuum-analyze` at
      10:39:47.668Z, this cycle (10:19:00.111Z), `written` 128,313: the 16
      donations windows' 128,312 and the cosponsors arm's 1. That is between
      the 10,000 dial and autovacuum's trigger (562,015).
    - **The vacuum on request.** The 10:41:00.545Z tick armed
      `ec-vacuum-analyze`: `dead_tuples > 60% of trigger + floor 24 hours →
      -00:00:01; on request 2026-12-14 10:39:47.668188+00`. The 10:43:02Z tick
      excluded `live (ec-vacuum-analyze)`. The 10:45:00.926Z reap read
      `succeeded: VACUUM`, 118,265 ms (12-07: 100.7 s). `last_vacuum` reads
      10:44:49.25Z and `last_analyze` 10:44:58.47Z.
    - **There was no wait row (M4).** The request unit's 476 s rest ran to
      10:47:43Z, after the vacuum had finished. The 10:49:00Z tick armed window
      1's unit. Its probe took 6.0 s over its objects by difference (12-07:
      5.4 s; 12-13: 6.1 s).
    - **The donations windows packed two a unit.** Window 1 ran 64.8 s alone
      and capped the unit. After that, each unit's first window ended under
      60 s, so a second window ran. The longest unit is 09:57:00Z's, 105.12 s
      (53.5 + 51.1): 45.1 s over the box because of the window in progress.
      The 16 windows took Σ 798.0 s over 537,138 rows (12-06: 16 units,
      662.6 s, 443,157 rows; 12-12: one unit, 3.94 s).
    - **The ramp held the first units.** Four daily jobs ran one at a time
      from 06:41Z (fe-inbound-rollup-refresh, vote-stats-refresh,
      refresh-derived-mvs-daily, rule-taggers-daily). Then came fe-crawl's
      unit (armed 07:01Z, 436.8 s), then ec-crawl's first. Then
      donor-rollup-refresh (07:15 → 07:47Z,
      1,793.3 s) held ec-crawl's second unit: held-off `units … (ramp)` to
      07:39Z and `units` 07:43–07:45Z. It armed at 07:49:01Z (reap-to-arm
      2,041 s).
    - **The blackout.** The 11:05:00Z unit's rest ran to 11:16:46Z, inside
      11:10–12:00Z. ec-crawl read `gated` 22 times, 11:17–11:59Z, and the
      close came at 12:05:00Z. No unit started inside the window.
    - **The hours.** `landing_until` → the close took **5.41 h** (12-12:
      2.95 h; 12-06: 8.50 h; 12-05: 7.03 h). The donations target (23:08:22.50Z
      12-13) → the close took 12.95 h (12-12: 10.09 h; 12-06: 15.63 h). The
      first unit → the close took 4.87 h, Σ wall 1,012.5 s.
    - **Rests:** 13 of 13 non-closing rows sit on the formula, off by 0.000 s.
      The close rested 21,600.052 s and wrote no `cooldown_waived_close`.
    - **No close found a landing waiting.** The closes in the window wrote
      `next_due_at` 02:40:00Z 12-14 (20:40:00Z close), 18:05:17Z (12:05:17Z)
      and 00:47:09Z 12-15 (18:47:09Z). The crawl was resting when each
      nightly armed, so FIX-1484's waiver line was not exercised.
  - **Sunday 12-20's landing pass (cc-448).** Sunday 12-20's landing, read at
    23:31Z 12-21 with `scripts/fix1484-read-pass.sql` and
    `scripts/fix1444-read-landing-hold.sql` (20:00Z 12-20 → 21:00Z 12-21, so
    Monday's nightly is outside it).
    - **The hold.** The nightly reaped at 23:17:00Z (wall 7,758.5 s, fec
      7,266.6 s), so `landing_until` was 05:44:55Z 12-21 and the ramp ran to
      06:44:55Z. No arm landed inside the hold.
    - **The crawl was resting when the hold began:** a quiet cycle had closed
      at 18:59:08Z 12-20 (cc-444).
    - **One pass followed:** 20 rows, 06:47:00 → 13:18:04Z. Every row carries
      `unit_box_seconds` 60. None failed, none was canceled, and no backoff
      tripped.

    | unit (12-21) | arm | wall s | rest s | rows | written ins / upd / del |
    |---|---|---:|---|---:|---|
    | 06:47 → 12:21:00 (16 units) | donations windows 1–16, one a unit | 74.1–110.8 | 741.1–1,107.7 | 824,308 | 48,748 / 124,410 / 0 |
    | 12:39:00 | votes | 3.97 | 240 | 875 | 875 / 0 / 292 |
    | 12:47:00 | cosponsors; appointments … investigation `(gated)`; **`stats_hold` `request`** | 50.34 | 503.4 | 105,878 | 1 / 0 / 0 |
    | 12:59:00 | stats windows 1–7 | 67.84 | 678.4 | 18,040 | 0 / 0 / 0 |
    | 13:17:00 | stats windows 8–16, the close | 64.35 | 21,600.1 (the cooldown) | 23,189 | 0 / 0 / 0 |

    - **Each donations window ran alone.** A window took 73–110 s over
      48,948–53,588 rows, so each capped its unit, and each unit rested 10 ×
      its wall. On 12-13/14 they packed two a unit.
    - **The longest unit** was 09:01:00Z's, 110.8 s.
    - **The request (M3).** The cosponsors unit stamped
      `vacuum_request:ec-vacuum-analyze` at 12:47:50.434Z, `written` 174,326.
      - The 12:49:00Z tick armed `ec-vacuum-analyze` `… → -00:00:01; on
        request …`. It was reaped `succeeded: VACUUM` at 12:53:01Z, 81.8 s.
      - There was no `wait` row (M4): the vacuum had ended before the
        unit's rest, and the 12:57:00Z tick armed stats window 1's unit.
      - Earlier, `ec-vacuum-analyze`'s floor arm (10:59:00Z, 153.4 s) ran
        between donations windows 14 and 15.
    - **The ramp held the first unit.** It ran nine jobs one at a time from
      05:45Z: the four dailies, odr's and osdr's vacuums, bill-details,
      vote-rolls and fe-crawl (312.7 s). ec-crawl read `yield` 27 times and
      `units (ramp)` twice, and armed at 06:45:02Z.
    - **The blackout.** The 10:55:00Z unit's rest ran to 11:09:10Z. ec-crawl
      read `gated` 25 times, 11:11–11:59Z, and armed again at 12:01:00Z. No
      unit started inside the window.
    - **The hours.** `landing_until` → the close took **7.55 h** (12-19/20:
      1.90 h; 12-13/14: 5.41 h; 12-12/13: 2.95 h). The donations target
      (22:57:49.49Z 12-20) → the close took 14.34 h. The first unit → the
      close took 6.52 h, Σ wall 1,547.3 s.
    - **Rests:** 19 of 19 non-closing rows sit on the formula, off by 0.000
      s. Every next arm came at or after its `next_due_at` (20 of 20).
    - **No close in the window found a landing waiting (V1).** The closes
      wrote `next_due_at` 19:18:04Z (13:18:04Z close) and 01:21:09Z 12-22
      (19:21:09Z close, a quiet one-unit cycle).
      - `cooldown_waived_close` reads 2026-12-19T21:36:08.506Z. That is a
        close inside Saturday 12-19's landing, which cc-444's window held
        and no run has read.
      - By cc-444's ticks, the next three ticks after it were `box:
        io_saturated`, `box: io_saturated` and the first `hold: landing`.
      - FIX-1484's waiver line is carried. cc-453 read that close (below).
  - **The waived close of 12-19 (cc-453).** Read at 03:49:28Z 12-23 with
    `scripts/fix1484-read-waived-close.sql`, which takes every bound from the
    key and so reads the next waived close unchanged. **A landing's hold stands
    above the waiver:** the hold is the dispatcher's own, and the waiver removes
    only `crawl_gate`'s `cycle_cooldown` refusal. So the crawl's three ticks are
    counted from the later of the close and `landing_until` (Craig, 12-21).
    - **The close:** 21:35:00 → 21:36:08.506Z 12-19, stats windows 11–16, 68.4
      s, `complete`, with no `next_due_at`. Its `completed_at` equals
      `ec_crawl.cooldown_waived_close`. The row does not carry the source instant
      the unit's NOTICE names.
    - **The span to the next arm, 175 ticks:** `box: io_saturated` 2 (21:37 and
      21:39Z), `hold: landing (provisional)` 30 (21:41 → 22:39Z), `hold: landing`
      142 (22:41 → 03:23:00Z), then the arm. A held tick reads no job, so none
      could name the cooldown. No row or held-off entry reads `cycle_cooldown`,
      and no crawl CALL was refused.
    - **The next arm:** 03:25:01.801Z 12-20, the first tick after
      `landing_until` (03:23:24Z), 97.8 s past it. Its unit started at
      03:27:00Z, inside the 6 h, and `crawl_gate` let it run: it took the
      landing's donations (target 21:10:14Z 12-19).
    - **What the waiver gained: 11.1 minutes.** A 6 h rest from the close would
      have ended at 03:36:08Z. The landing's hold covered the rest of it.

**The cosponsor arm's ANALYZE (FIX-1458, cc-446).**

- **The question.** `rebuild_entity_connections_cosponsors()`, as FIX-1456 D3
  left it (`675d2a68…`, live until cc-451), analyzed all of `entity_connections` after any
  merge that writes a row.
- **How it was measured.** cc-446 EXPLAINed every reader of the table the
  tree sends (75 statements, 121 forms) on the clone. It ran the fill and
  then 1, 2,600 and 25,000 rows on a planted set of 100,000, before and after
  an ANALYZE, with twelve ANALYZEs of the base as a control.
- **The rule as written reads KEEP,** so nothing is built and nothing is
  held.
  - At N = 1, three judged plans differ between "no ANALYZE" and "one
    ANALYZE". At 2,600 two differ, and at 25,000 one.
  - Two ANALYZEs in a row with no write between also change 3 and 2.
  - A write with no ANALYZE changes none.
  - After the writes, no reader takes a plan the base's twelve re-samples
    don't. Only the fill (96,101 rows into a type the statistics held at
    3,899) does, for four readers, and only as BitmapAnd child order or hash
    side; no scan or index changes.
  - Read that way, the outcome is FLOOR at 25,000, or REMOVE by access path.
    Craig rules.
  - **Craig ruled REMOVE (12-20 16:49 PST),** not FLOOR and not KEEP. The
    push is one class-P push after cc-448's report, carrying this file and
    cc-445's `fix1525_1_…`.
- **What else keeps the statistics:**
  - autovacuum's analyze, at 50 + 0.02 × reltuples ≈ 140,000 changed rows
    (a walker run's 2,600 is 1.8 % of it);
  - `ec-vacuum-analyze`'s `VACUUM (ANALYZE)` (§"Every VACUUM row is
    dispatched"), at least once a day on its floor and on the crawl's
    request after a cycle writes 10,000;
  - every other arm's unconditional trailing ANALYZE when that arm is not
    gated.
- **What the ANALYZE costs.** 0.32–1.37 s on the clone, 30,011 blocks each,
  ~29,700 of them outside shared_buffers. Prod's figure is unread.
- **The one reader of its values.** `refresh_connection_type_counts()`
  publishes `most_common_freqs × reltuples`. Across twelve ANALYZEs that
  reading spreads ±11 % around the true `co_sponsorship` count.
- **Where it is recorded.** The measurement is
  `scripts/fix1458-measure-analyze.sql`, run with
  `node scripts/db-query.mjs --local --call --timeout 50min --file …`, local
  only. It leaves the clone's stamps and `reltuples` moved, as every
  rolled-back ANALYZE does. The record is
  `docs/audits/2026-12-19-fix1458-cosponsor-analyze.md`.
- **Built by cc-449, pushed by cc-451.**
  - **The file:** `20261222002000_fix1458_1_ec_cosponsors_arm_no_analyze.sql`
    (held in `supabase/held/` until cc-451). The arm's `md5(prosrc)` goes
    `675d2a6836402c235107e0f8a1686ae8` → `93655201bf3bb0be2825ddd89421c793`.
  - **What leaves the body:** D3's comment and its three lines
    (`IF v_deleted + v_updated + v_inserted > 0 THEN`,
    `ANALYZE public.entity_connections;`, `END IF;`). One three-line comment
    replaces them. Nothing else moves: the signature, no `SET`, the set's own
    `ANALYZE _ec_cosponsors_set`, the merge, the returned row, the NOTICE and
    the grants.
  - **The revert:** `scripts/fix1458-revert-ec-cosponsors-analyze.sql`, which
    is `20261126007000`'s body byte for byte. It is guarded both ways and drops
    nothing.
  - **The proof:** `packages/data/src/__tests__/fix1458-ec-cosponsors-analyze.test.ts`.
    On the clone, the control is a one-row merge on the old body; it reads
    `analyzed: true` by FIX-1456's instrument. On the new body, a one-row
    insert, a merge from empty, a withdrawal and a flip each read
    `analyzed: false`. Each one's edges, returned row and NOTICE equal the old
    body's on the same state.
  - **What keeps the statistics without it:**
    - autovacuum's analyze, at about 140,000 changed rows;
    - `ec-vacuum-analyze`'s `VACUUM (ANALYZE)`, daily on its floor and on the
      crawl's request. The arm's rows count toward that request: the crawl
      unit (`20261208002000`) counts each generic arm's writes by difference of
      `entity_connections`' xact counters, and a cycle at 10,000 stamps it;
    - the other seven arms' trailing ANALYZE when they are not gated.
  - **The count's wait:** `refresh_connection_type_counts()` publishes
    `most_common_freqs × reltuples`. A write's `co_sponsorship` count now waits
    for the next ANALYZE of any kind, a day at most.
- **Pushed (cc-451), 2026-12-22 02:21:33Z**, one class-P push with FIX-1525's
  file. Prod's `md5(prosrc)` went `675d2a68…` → `93655201…`, with no `SET` and
  the ACL as it was.
  - **Before the push:** the last eight cosponsor units that merged took
    43–46.5 s each.
  - **What was owed (read by cc-453, below):** the first cosponsor unit
    that writes a row on the new body, its wall and rows beside those
    (`scripts/fix1456-read-cosponsor-units.sql`), and that the arm ran no
    ANALYZE.
  - **How to read the ANALYZE.** `pg_stat_statements` cannot show it:
    `track` is `top` on prod, so a statement inside a function has no row. Its
    one `ANALYZE public.entity_connections` row is a single top-level call
    (9,961.6 ms). Read `analyze_count` in `scripts/held-push-read.sql`
    instead. It was 115 at 02:21:41Z, and it counts every arm's ANALYZE and
    every `VACUUM (ANALYZE)`.
  - **The revert's run line,** from the primary checkout:
    `node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1458-revert-ec-cosponsors-analyze.sql`
  - **The first units on the new body (cc-453, read 03:49Z 12-23): each clause
    met.**
    - **(a)** Both functions read the pushed md5s, head `20261222002000`.
    - **(b)** Two cosponsor units have merged since the push, each 8 to 11 s
      under the old 43.0–46.5 s, and each unit's rows equal the non-withdrawn
      rows created before it:

      | start (UTC) | seconds | rows | inserted |
      |---|---:|---:|---:|
      | 12-22 13:33:00 | **35.3** | 105,880 | 2 |
      | 12-23 02:19:00 | **35.4** | 105,898 | 18 |

    - **(c) The count closes.** `analyze_count` read **116**, one more than the
      115 of 02:21:41Z 12-22. The other seven arms (appointments, oversight,
      holds, gifts, lobbying, contracts, external) analyze whenever their body
      runs, and none ran: every one of their units since the push is `(gated)`.
      The one is `ec-vacuum-analyze`'s `VACUUM (ANALYZE)` of 12:57:00Z 12-22,
      and `last_analyze` still reads its 12:57:08.963Z, before both cosponsor
      units. So neither unit analyzed the table.

  `scripts/fix1458-measure-analyze.sql` refuses any body but `675d2a68…`. It
  measures the body that was live before the push.

### Upgrade Path

| Trigger | Upgrade | Cost |
|---------|---------|------|
| DB > 400MB OR egress consistently > 4GB/mo | Supabase Pro | $25/mo (250GB egress, 8GB DB) |
| Fluid CPU > 3h/mo consistently (with Cloudflare bots blocked) | Vercel Pro | $20/mo (1000h CPU) |

After upgrading:
```sql
UPDATE platform_limits
SET plan = 'pro', included_limit = [new_value]
WHERE service = 'supabase' AND metric = 'egress_bytes';
```
No code deploy needed — the dashboard reads from this table.

---

## Monitoring

### Status Checks

```powershell
# Local
(Invoke-WebRequest "http://localhost:3000/api/claude/status" -UseBasicParsing).Content

# Production
(Invoke-WebRequest "https://civitics-civitics.vercel.app/api/claude/status" -UseBasicParsing).Content
```

The status API runs 6 self-tests:
1. Supabase connectivity
2. Officials table has data
3. Proposals table has data
4. Votes table has data
5. Entity connections table has data
6. `nightly_ran_today` — will fail if cron is disabled (expected during dev)

### External request-path probe (FIX-1026)

`.github/workflows/platform-snapshot.yml` carries the **`request-path-probe`**
job. Since FIX-1127 it is the workflow's *only* job — the snapshot trigger that
gave the file its name moved to a Vercel cron (see below) — so anything red here
means the probe, and the probe means the site. It curls `/`, `/officials` and
`/api/officials/<id>/responsiveness` (3 attempts × 20 s, `--max-time 25`) and
exits non-zero if any endpoint never returns 200.

The third path is `/responsiveness` and **not** `/summary`, deliberately:
`/summary` fails open (it answers 200 with `summary: null` when the database is
unreachable), which makes it blind to exactly the outage this job exists to
catch. This doc said `/summary` until FIX-1127; the workflow has always used
`/responsiveness`.

**Detection latency is ~1 hour, not minutes.** GHA cron does not honour its own
schedule: configured `*/10`, the observed gaps on 2026-08-11..12 were 38, 50,
56, 63, 87, 107 and 153 minutes. Read the *observed* run history, never the cron
expression. For minutes-scale detection, add an external uptime service
(UptimeRobot's free tier does 5-minute checks) — zero repo code, configured
entirely in that service's dashboard.

**Three properties are load-bearing — do not "tidy" them away:**

1. There is **no** workflow-level `concurrency` block. A workflow-level
   `cancel-in-progress` makes the whole run's conclusion `cancelled`. (This
   property used to read "concurrency lives on the `trigger` job, not at
   workflow level"; FIX-1127 removed that job, so the rule is now simply that
   neither level gets one.)
2. The probe job has **no** concurrency group, so a later run cannot cancel it.
3. Its worst case (~3.5 min) sits far inside `timeout-minutes: 10`, so it always
   concludes `success` or `failure`.

**Why:** during the 2026-08-11 outage the five snapshot runs at 08:28, 09:31,
10:27, 11:17 and 12:00 UTC all hung and were cut off by `timeout-minutes: 5`.
**GitHub reports a timeout-expired job as `cancelled`, not `failed`, and sends no
notification for a cancelled run.** The signal spanned the outage exactly and
could not page anyone. Verified on run `31478090511` (09:31:46 → 09:36:49,
conclusion `cancelled`).

**Where the page goes:** GitHub emails scheduled-workflow failures to whoever
last committed the workflow file — currently
`Civitics Platform <civitics.platform@gmail.com>`. If that inbox is unwatched,
this alert is decorative.

**Which host it tests (FIX-1057, 2026-09-04):** `https://civitics.com` — through
Cloudflare, the path a real user takes. It curled the `vercel.app` origin until
then and was blind to every edge-layer failure; on 2026-08-12 civitics.com served
Cloudflare 526 all day while this job stayed green. The flip was blocked by
`security_level=under_attack` challenging every non-browser client, and was
unblocked by a narrow WAF rule (`Probe skip (FIX-1057)`) that matches a secret
header and skips **only** the security level. The zone posture did not change, so
an external uptime service is still blocked. The secret lives in the
`PROBE_HEADER_SECRET` GHA secret and the WAF rule expression — rotate both
together, or the probe goes permanently red. See `docs/CLOUDFLARE.md` §"The one
custom rule that does exist is security, not caching".

### Front-door watchdog (FIX-1130)

`/api/cron/front-door-watch`, every 15 minutes from a Vercel cron entry in
`apps/civitics/vercel.json`. Emails `ADMIN_EMAIL` on the Resend rails with
subjects `[Civitics][FRONT DOOR DOWN]` / `[Civitics][FRONT DOOR RECOVERED]`,
and since FIX-1446 `[Civitics][DATABASE UNREACHABLE]` /
`[Civitics][DATABASE REACHABLE AGAIN]`.

**What it watches that nothing else could.** The Supabase front door (Cloudflare
→ Kong → PostgREST/pooler) can wedge on its own and stay wedged after Postgres
underneath has recovered. On 2026-08-31 it did exactly that: `edge_logs` shows
**sixteen consecutive hours at 100.0% Cloudflare-class 52x**, and
`pg_postmaster_start_time()` still reads `2026-08-31T23:01:12Z` — the project
restart that cleared it. Cloudflare's analytics for civitics.com showed **zero
5xx across the same 24 hours**, because the wedge was on the *data* front door,
not the website's edge. The sync canary rides Postgres and was blind. The
request-path probe did go red three times (11:49, 18:11, 22:52 UTC) but its
first red was five hours after onset, and a red GHA run is not a page.

**RUNBOOK — the watchdog restarts the project itself on the 4th consecutive
Logs-arm DOWN tick, about 77 min after the front door went total (FIX-1285 /
FIX-1286, `FRONT_DOOR_AUTO_RESTART`); the hand restart is the fallback**
(dashboard → Project Settings → General → Restart project). Prod is armed
(`mode: "arm"` on every tick since 2026-10-07 04:00Z) — see "Auto-restart" below. **Postgres is usually healthy during this failure;
do not go hunting for a slow query first.** Confirm the restart landed with
`pg_postmaster_start_time()` afterwards. **A `DATABASE UNREACHABLE` page is not
this failure, and the watchdog never restarts for it:** read the dashboard's
Disk IO % consumed and whether the database answers at all; a restart is
yours, by hand (FIX-1446, below).

**Two instruments, both Postgres-free by design** (FIX-1130 puts that in scope
explicitly — the detector must not need a Postgres connection to report that the
thing in front of Postgres is broken):

1. A direct `GET /rest/v1/` liveness probe, 3 attempts × 5 s. **A 401 means
   healthy** — PostgREST rejects on key class before touching the database, which
   is exactly why that endpoint is the right target. The predicate is "any status
   < 500", not "200".
2. The Supabase Logs API over `edge_logs`, four closed 15-minute buckets.

**It reads 52x, not 5xx, and that is the whole design.** Across 550 healthy
15-minute buckets (six days), `n_52x` is p50/p90/p95/p99 = 0 and 544 of 550 are
exactly zero. A bucket is RED at `n_52x >= 3 AND n_52x/requests >= 0.5`; measured
wedge buckets run 95.8–100%, every non-outage bucket runs ≤ 7.1%. A 5xx-ratio arm
was designed in and **removed**: on 2026-09-01 the front door served up to 67.7%
5xx in a bucket while healthy (statement timeouts under I/O load — see
`docs/audits/front-door-degradation-2026-09-01.md`), so that arm would have paged
with the restart runbook attached, which was both wrong and harmful advice.

**The 503 arm pages "database unreachable" and never restarts (FIX-1446).** On
2026-11-23 the front door served 99.1% 5xx at 01:00Z (192 × 503 of 216) with
0 × 52x; every tick read `ok`, nothing paged, and Craig found the site down at
01:53Z. A 503 is PostgREST answering and unable to reach Postgres; a statement
timeout answers 500 / 504 (09-01's afternoon was 583 × 500 and 112 × 504, not
one 503). A bucket is 503-RED at `n_503 >= 10 AND n_503/requests >= 0.5`, and
the watchdog pages `[Civitics][DATABASE UNREACHABLE]` when the two newest closed
buckets are both 503-RED — on its edge, then hourly, like DOWN — and
`[Civitics][DATABASE REACHABLE AGAIN]` once when they clear. A wedge outranks
it: a tick that is both reads DOWN. The restart decision does not see it (a
503 tick is "any other tick" and clears the hold), so **the remediation is
yours**: read the dashboard's Disk IO % consumed and whether the database
answers at all; on 11-23 the disk IO budget was spent in the pass after a
landing, and a dashboard restart cleared it. Calibrated on the seven days the
Logs API held on 2026-11-27 (671 buckets): outside the outage not one bucket
carries a 503, and replayed it pages 11-23 at the 01:30Z tick (about 22 min
before Craig) with the all-clear at 02:00Z — three minutes before his restart,
while 01:45Z still read 62% 5xx of 500 / 504, which no arm pages. The fixtures
are `OUTAGE_1123` and `WEEK_1120` in `packages/db/src/__fixtures__/front-door-series.ts`;
the rule and its distribution are "THE 503 ARM" in `front-door-verdict.ts`.

**Dedup is stateless** — the verdict keeps no state, so DOWN pages on the
transition tick and thereafter at most once an hour (the probe arm marks every
tick a transition, so a dead probe pages every 15 min), and RECOVERED fires on
an exact bucket-shape edge. Replayed against 2026-08-31 it declares DOWN at
06:47 (32 min after the wedge went total) and sends 19 emails across the
17-hour outage. Replayed against six healthy days it sends three, all on
2026-08-29 — which is the FIX-1125 outage, a true positive. (This section once
said there is no Postgres-independent state store. There is one now: the
Upstash database the FIX-1125 memory ring writes. The restart decision below
keeps its state there; the verdict still does not need any.)

The logic is pure and unit-tested against both real series in
`packages/db/src/front-door-verdict.test.ts`; the route only does the I/O.

**Auto-restart (FIX-1285, FIX-1286).** The detector was right three times —
08-31 (~17 h), 09-22 (~8 h), 10-06 (8 h 40 m) — and each wedge waited for a
person. `POST /v1/projects/{ref}/restart` is the same restart the dashboard
button issues, so the watchdog decides it itself, in
`packages/db/src/front-door-restart.ts`, built on the verdict's **Logs arm**. In
order:

1. The tick must be a **Logs-arm DOWN**: the two newest closed buckets both RED.
   Any other tick, including a DOWN the direct probe declares on its own, clears
   the count.
2. It must be the **4th consecutive** such tick. Ticks 1–3 are `none`, and the
   reason counts them: `DOWN tick N of 4`.
3. No restart in the last **60 minutes**, and fewer than **2 in 24 h** — a
   restart loop is worse than an outage. Every attempt counts, whatever it
   answered, so a dead token is not retried every 15 minutes.
4. Then the mode: `off` → nothing; `report` → `would_restart`; `arm` with the
   token → `restart`; `arm` without it → `would_restart` and a warning.

**Why the Logs arm carries it and the probe does not.** FIX-1285 shipped a rule
that skipped whenever the direct probe answered. Every 10-06 `[FRONT DOOR
DOWN]` subject was the Logs arm's ("the two newest closed buckets are both >=
50% …"), none the probe's, and every prod row since reads `probe_answered`
true. The keyless `GET /rest/v1/` is answered in front of the wedge, so that
rule made the armed restart inert for the wedge it exists for (FIX-1286). The
probe is now reported in every reason (`probe answered|dark`) and gates
nothing. It is otherwise **unchanged**: a keyed probe would put Postgres on the
detector's hot path, which FIX-1130 rules out. That is a future design option,
not a fix. The Logs arm can carry the restart alone because of FIX-1130's
calibration: healthy buckets run `n_52x` p99 = 0, wedged ones ≥ 95.8 %.

**Why ticks, not minutes.** A 30-minute hold sits exactly on the 15-minute tick
lattice. The ticks fire at :28.4–:28.6, so at the third DOWN tick "held ≥ 30
min" is decided by a few hundred ms of cron jitter (cc-207 §3.2). A counter
cannot see the clock: `front-door-restart.test.ts` replays the same series with
ticks at :28.400, :28.600 and one tick 2 s late, and gets the same restart
ticks.

**Why 4, not 3.** A Logs-arm DOWN already means two closed RED buckets — at
least 30 min of total 52x before the first counted tick. A short outage that
clears by itself is then DOWN for exactly three ticks. The 08-29 FIX-1125 event
(RED buckets starting 06:15, 06:30, 06:45, 07:00) counts 06:47, 07:02 and 07:17,
and is not DOWN at 07:32, so a 3-tick hold would restart a front door that had
just recovered. With 4, onset → restart is about 77 min: 45 min after the
Logs-arm DOWN edge.

The project health endpoint (`GET /v1/projects/{ref}/health?services=db,pooler,rest`,
read token) is read once three DOWN ticks are counted and is **reported in the
reason, never gated on**. What the control plane says about itself during a
wedge has never been measured. On a healthy box it answers 200 with all three
`ACTIVE_HEALTHY` (read 2026-10-07 02:33Z).

| env var (Vercel, Production) | meaning |
|---|---|
| `FRONT_DOOR_AUTO_RESTART` | `off` · `report` (default when unset; any unknown value also reads as `report`) · `arm` |
| `SUPABASE_MANAGEMENT_RESTART_KEY` | A **separate** fine-grained token. The restart endpoint needs `project_admin_write` (OAuth scope `projects:write`; 200 `{}`, 401/403/429), which the token dialog calls **Project Settings → Read and write**. That level also allows pausing, restoring, updating and **deleting** the project — there is no restart-only scope — so keep the token in Vercel Production only. `SUPABASE_MANAGEMENT_API_KEY` stays the read token for the Logs and health reads. |

**State, in Upstash** (`UPSTASH_REDIS_REST_URL` / `_TOKEN`, the ring's
credentials). One `MGET` of five keys per tick (~2,900 commands a month) and
nothing written on a healthy tick:

| key | written | expiry |
|---|---|---|
| `civitics:front_door:down_ticks` | `INCR` on every counted tick (`EXPIRE` on the first); deleted on the first tick that does not count | 24 h |
| `civitics:front_door:down_since` | the first counted tick (`SET … NX`), for the reason's "since"; deleted with `down_ticks` | 24 h |
| `civitics:front_door:last_restart_at` | each restart attempt | 24 h |
| `civitics:front_door:restarts` | each attempt; a JSON list of ISO instants, trimmed to 24 h on write | 24 h |
| `civitics:front_door:would_restart_sent` | a WOULD FIRE email; deleted with `down_ticks` | 6 h |

If Upstash does not answer, the decision is `none` ("state store unreachable")
and the DOWN email says so: it fails **safe**, never open.

**The three emails.** Each one rides the DOWN/RECOVERED rails above, which are
unchanged:

- `[Civitics][FRONT DOOR RESTART ISSUED] HTTP 200 — Supabase project restart at
  DOWN tick 4, … min` is sent when the restart was requested. It carries the
  reason, the health read and the status code. `… FAILED — HTTP 401` means the
  token was refused, and the attempt still counts toward the cap. After a
  restart, expect RECOVERED once two clean 15-minute buckets have closed.
- `[Civitics][FRONT DOOR RESTART WOULD FIRE] report mode — …` means the armed
  watchdog would have restarted at this tick. It is sent once per outage, and
  sent again after 6 h inside a longer one.
- The DOWN email gains one line: `Auto-restart (FIX-1285, …): <action> —
  <reason>`. A `skip` shows up only there.

The route's JSON and its `data_sync_log` row carry
`restart: {action, reason, mode, downForMs, down_ticks, state_store, health,
issued, state_write, emailed}`. The row lands on DB-reachable ticks only.

**The gap is accepted, and the next row says what it swallowed (FIX-1348,
option b).** A wedge that hides Postgres swallows the breadcrumb: on 10-25 the
rows stop at 11:15:28 and resume at 13:45:28, nine ticks, the seven DOWN ticks
among them. Upstash was at its request cap the same hours (`state_store:
unreachable: … max requests limit exceeded`), so no record of those ticks
existed anywhere. Since cc-260 each tick reads the newest `front_door_watch`
row's `started_at` before its INSERT. The first tick that can write then
carries `metadata.backfill = {missed_ticks, from, to, buckets, state, reason,
mode, state_store}`. `from`/`to` bound the gap. `buckets` are the four closed
buckets that tick already holds (the 10-25 13:45 row held 12:45, 13:00 and 13:15
RED), so a gap longer than an hour is covered for its last hour only. The key is
`null` on a tick with no gap, and `{error}` when the newest-row read failed, in
which case the INSERT still runs. During the outage the alert emails are the
live record. Nothing off-box survives an Upstash cap. **FIX-1348 (a)**, an
off-box breadcrumb outside that cap, stays filed and is not built.

```sql
SELECT started_at, metadata->'backfill' FROM data_sync_log
WHERE pipeline = 'front_door_watch' AND metadata->'backfill' <> 'null'::jsonb
ORDER BY started_at DESC LIMIT 20;
```

**Known risks, stated and accepted:**

- A restart cannot read the FIX-950 interlock (`prod_session_state()`), because
  the database is unreachable by definition. A supervised landing that is under
  a 77-minute total wedge is already dead.
- A wedge that the Logs API cannot see (the API itself dark or unavailable for
  the duration) never counts a tick, so it never restarts. The probe still pages
  DOWN every tick; the hand restart is the fallback.

Replays (`front-door-restart.test.ts`; both probe models agree): 08-31 restarts
at 07:32 and 08:32, 77 min after the wedge went total, then the cap holds. 10-06
restarts at 17:47 and 18:47; the hand restart came at 00:46. 08-29 restarts
nothing. The five other healthy days and the 09-01 statement-timeout window
count no tick at all.

### Cost detection: what watches money, and what acts on its own (FIX-1044/1045/1046)

Added 2026-08-16 after the 2026-08-15 crawl burned ~$21/day for 16 hours without
anything paging. The alert system was healthy; it was watching the wrong things.
All of the below rides the existing `platform-snapshot` cron — no new workflow,
no new substrate. That cron is a **Vercel cron at `*/30`** since FIX-1127
(`apps/civitics/vercel.json`); it was a GHA `*/10` that actually fired about
every 6 hours before that, which is the number every "detects in" figure below
was really operating under. Since FIX-1411's retry (cc-454) the 30 minutes are
two entries: the parent at `0 * * * *` runs both halves, `/usage` alone at
`30 * * * *`. Every alert pass rides the usage half, so its cadence did not move.

**R7 split (2026-10-10 → 10-11, FIX-1292), now reverted.** For one day the
route's two halves fired on separate crons, so the off-box ring could show
which half carries the half-hour swap-in burst: `/api/cron/platform-snapshot/usage`
at `7,37` (the usage write and every alert pass below) and
`/api/cron/platform-snapshot/status` at `22,52` (the status write alone).
cc-216 read verdict **(B), the status half**, and restored the single `*/30`
parent entry. The half routes and the shared runner,
`platform-snapshot/_lib/run-platform-snapshot.ts`, stayed in the tree.
Detection latency was the same throughout.

**The hourly status half was tried and reverted (cc-381 → cc-385, FIX-1411).**
For two ticks the parent fired at `0 * * * *` and `/usage` alone at
`30 * * * *` (deployed 2026-12-09 02:19:56Z). pg_cron logged `job startup
timeout` for `box-health-probe` and `dispatcher-tick` at 03:01:00.000216Z and
04:01:00.003803Z, the first two parent ticks on the hourly line, against none
in the 7 days before. The ring read those `:02` samples at 598.9 and 567.6
swap-ins/s (load1 2.19, 1.92; `io_time_pct` ≤ 2.5 %), beside cc-381's before
median of 555.7, so the burst did not grow. It was both causes, and the
expression was not one of them. In the 24 h before, every status half started
at or after `:01:00.6` (median `:01:07`), just after pg_cron's `:01:00`
launches. Every parent tick since 02:20Z has started between `:00:39` and
`:00:50`, on `0 * * * *` and again on `*/30` after the revert (05:00Z,
05:30Z), for a reason those reads do not show. From that early start, the
run's length decides. The three ticks that followed a 60-minute gap ran
27–40 s across `:01:00`: two timed out, and at 05:01Z the probe and the tick
took 7.4 s and 6.4 s against the 10 s limit. The one that followed a 30-minute
gap ran 12.1 s and ended at `:00:51`. So `*/30` no longer has the margin it
had, and a slow 30-minute tick can still cross `:01:00` or `:31:00`. A second
attempt at FIX-1411 starts from
[the evidence file](audits/2026-12-09-fix1411-hourly-status-evidence.md).

**The status half's start second (cc-424, FIX-1518).** On the `both` and
`status` paths the runner now waits for second 2 of a minute before
`writeStatusSnapshot`, and starts at once when it gets there at or after
second 2 and before second 10: `STATUS_START_SECOND = 2` and
`STATUS_START_WINDOW_END_SECOND = 10` in
`apps/civitics/src/lib/status-start-second.ts`. Second 2 is just after
pg_cron's second-0 launches (`box-health-probe` every minute,
`dispatcher-tick` on odd minutes). The old accident's earliest start, 0.6 s
after one, never met a timeout. From second 2 a run has 58 s before the next
launch of any minute, so nothing aims for `:01` or `:31`; one that starts late
inside the window has at least 50 s. The window's end keeps an invocation that
lands just past second 2 from waiting a whole minute. The longest wait is
52 s, from second 10.000. The wait sits before `writeStatusSnapshot`, so
`query_time_ms` does not include it; the route's ack carries it as
`status_start_wait_ms`, and one `console.info` line carries the same number.
The usage half and its place first in the run did not move, nor did the alert
passes after the status write, the `*/30` line in `vercel.json` or
`maxDuration` (the project's `functionDefaultTimeout` reads 300 under fluid
compute). To revert, make a new commit reverting `59e35a9a`, and only after the
retry below is reverted: the hourly line rests on this wait. The owed read came
back clean (T1 of `scripts/fix1411-read-status-ticks.sql`: 138 runs to 05:01Z
12-17, every start at second 2.2–9.2 of `:01` or `:31`, the longest 47,425 ms,
no `job startup timeout`).

**The retry (cc-454, FIX-1411).** The status half runs hourly again. Two lines
in `apps/civitics/vercel.json`: the parent `/api/cron/platform-snapshot` at
`0 * * * *` (both halves) and `/api/cron/platform-snapshot/usage` at
`30 * * * *` (the usage write and every alert pass, which keep 30 minutes). The
status tiles are up to 60 minutes old instead of 30, and the status snapshot's
freshness pair is 150 min amber / 4 h stale (`STATUS_SNAPSHOT_*` in
`apps/civitics/src/lib/snapshot-freshness.ts`); the usage pair stays 75 min /
2 h. What changed between the tries is FIX-1518's start second, above. The
first try's runs began at about `:00:42` and ran 27–40 s across `:01:00`; the
same run begun at `:01:02` ends before `:01:50`, ahead of the next launch at
`:02:00`. **The watch's rule:** a tick is clean when the status row started at
second 1–12 of `:01` or `:02` (one at `:02` has until `:03:00`) and ended before
`:02:00`, and no `job startup timeout` starts inside a status run. A timeout
inside a run, or a start outside second 1–12 of `:01` or `:02`, reverts the
retry; a run that only ends late is reported. Read it with T1 and T2 of `scripts/fix1411-read-status-ticks.sql`. **Revert:** one new commit
reverting cc-454 Item 1's (`feat(app): FIX-1411 the status half of the platform
snapshot runs hourly again …`), which puts back the single `*/30 * * * *` entry
and the one 75 min / 2 h pair.

**Four layers, fastest first:**

| Layer | Signal | Detects in | Where |
|---|---|---|---|
| Cloudflare edge volume | origin-reaching req/hr | ~1–2 h | `cloudflare.origin_requests_hourly` |
| Closed-loop mitigation | 2 breached hours | ~2–3 h, then **acts** | `pipeline_state.cf_mitigation_loop` |
| Burn rate | day-over-day $ vs trailing median | ~1 day | `burn.vercel.daily_usage_usd` |
| Monthly bands (pre-existing) | MTD % of limit | days | `platform_alert_state` |

**How much credit is left, and the day it runs out,** is in the nightly receipts,
section 13 (cc-494): Vercel's own cycle, at the last seven days' average. It is
printed only.

**Why the Cloudflare layer exists at all:** it is the only near-real-time,
script-readable counter in the stack. Vercel's billing data is cumulative and
steps once per day, so the 30-minute cron buys *zero* extra resolution on any
Vercel metric — consecutive snapshots are byte-identical. Supabase's feed watches
the database, not the request path. Upstash exposes no usage API.

**The trigger is origin-reaching requests, not total edge requests** — those are
the ones that cost money (~$1.23e-4 each, measured), and it makes every layer
self-limiting: while a mitigation absorbs a crawl, the metric collapses and the
alarms correctly go quiet instead of paging about free traffic.

#### The loop can change production edge config

On a sustained spike the cron raises Cloudflare's `security_level` to
`under_attack` **by itself**, then emails what it did. It reverts after 6h.
**Full behaviour, safety rails, and how to tell an automatic change from a manual
one: `docs/CLOUDFLARE.md` → "The platform now WRITES to this zone".**

**The loop proves its own write scope** (FIX-1047) rather than discovering it
mid-incident: twice a day it issues an idempotent `PATCH` of the security level
the zone already has. 200 = Edit, 9109 = Read-only; nothing changes at the edge.
The card reads `armed ✓ verified` / `ALERT-ONLY` / `armed (unverified)` /
`disarmed`. Token scope history and the audit-log rationale are in
`docs/CLOUDFLARE.md`.

**To force a real trip in a verify run:** set `CF_TRIP_ORIGIN_REQ_THRESHOLD=50`
in the Vercel env. Two breached hours will trip for real, email, hold 6h, and
auto-revert. The card flags `threshold OVERRIDDEN` in amber until you remove it.

**To disable the loop** (any one; all leave detection and alerting fully live):

```
# 1. Kill switch — Operations tab, or:
UPDATE pipeline_state
   SET value = jsonb_set(value, '{cf_auto_mitigation,enabled}', 'false')
 WHERE key = 'kill_switches';

# 2. Env hard-kill (works even if the DB read fails) — Vercel project env:
CF_AUTO_MITIGATION_ENABLED=false

# 3. Revoke Zone Settings:Edit from CLOUDFLARE_API_TOKEN.
```

#### Reading the state

```bash
# What the loop is doing and why
node scripts/db-query.mjs --prod "SELECT value FROM pipeline_state WHERE key='cf_mitigation_loop'"

# The edge counter, straight from Cloudflare (bypasses the snapshot entirely)
node scripts/cf-analytics.mjs --hours 24

# The zone's security level, and this box's write scope (FIX-1413, cc-368)
node scripts/cf-security-level.mjs --get                 # value, modified_on
node scripts/cf-security-level.mjs --probe               # PATCH of the level it has: 200 = Edit, 9109 = Read-only
node scripts/cf-security-level.mjs --set <level> --yes   # writes, then reads back; a prod edge change

# Latest snapshot's view of all four layers
node scripts/db-query.mjs --prod "SELECT payload->'cloudflare_edge'->'latest', payload->'cf_mitigation'->>'action', payload->'burn_rate'->>'reason', payload->'vercel_billing' FROM platform_usage_snapshot ORDER BY fetched_at DESC LIMIT 1"
```

**Under Attack is still on (FIX-1413).** cc-368 turned it off at 2026-12-05 23:47:22Z and
turned it back on at 2026-12-06 00:21:38Z: one IP walked the site at ~1,700 origin
requests an hour, under the app limiter's per-IP buckets and under the loop's 3,000/hr.
The figures and what a next exit needs: `docs/CLOUDFLARE.md` §Pending.

**The day after the 34-minute exit (cc-374, read 23:48Z–23:57Z 12-07;
FIX-1413 open).** Read it: `node scripts/cf-analytics.mjs --since
2026-12-06T00:21:38Z --hours 24`, and the burn-rate statement below.

- **The edge, 24 h from 00:21:38Z 12-06:** 7,805 requests, 1,908
  origin-reaching and 4,178 mitigated. The busiest origin hour had 152
  (11:00Z 12-06), far below 1,500. The next 24 h, to 23:48Z 12-07, held 5,160
  origin-reaching, with the busiest hour at 647 (17:00Z 12-07).
- **The burn-rate layer cannot answer for 12-06.**
  - Every snapshot from 00:01Z 12-04 to 23:31Z 12-07 reads `day 29
    consumption $0.3322` (`latest_mtd_day` 29, `history_days` 12). Only the
    median moved, from $0.1660 to $0.1934 (2.0× → 1.7×, "Normal").
  - The layer has not reached a December day.
  - The same snapshot's calendar month reads Vercel usage of $1.8858 month to
    date over 7 days, projected usage $8.35 and credit used 9.4 %.

```sql
SELECT payload -> 'burn_rate' ->> 'reason', min(fetched_at), max(fetched_at), count(*)
  FROM public.platform_usage_snapshot WHERE fetched_at > '2026-12-04T00:00Z' GROUP BY 1 ORDER BY 2;
```

**Across a month boundary (FIX-1494, cc-484).** The function returns one row per
`window_days` value, with no month, and its 14-day window spans two months until
about the 14th. Read it: `SELECT * FROM public.get_platform_daily_cost_deltas(12)`.
The rule (`packages/db/src/burn-rate.ts`) gives each index its month:

- **The date comes from the clock.** Today is the function's own bucket, the
  instant less 7 hours in UTC. An index up to one past today is this month's; a
  larger one is last month's. On the last day of a month, an index of 1 is the
  next month's day 1.
- **Order is by date,** and a day's consumption is its reading less the day
  before's. Any day after a gap is skipped.
- **Day 1 counts, and needs no day before it.** The counter restarts with the
  month, so day 1's reading is one day's consumption: $0.3472 in December, beside
  $0.2721, $0.2896, $0.2357 and $0.2973 for days 2 to 5 (prod, 12-09 and 12-26).
- **The median is the seven days before the latest one,** whichever month they
  are in.
- **The verdict names the day the money was spent,** Pacific (cc-487):
  `2026-12-24 consumption $1.1878 vs …`, and `latest_date` the same day.
  `latest_mtd_day` keeps the counter's index, which is one higher. Snapshots
  before that deploy read `day 25 (2026-12-25)` for the same spend.
- **Index N holds Pacific day N − 1,** and index 1 the old month's last day: the
  charges are asked for from 00:00Z on the 1st, which is still the day before in
  Pacific time. FIX-1099's replay has the pairs day by day (`docs/audits/2026-09-28-fix1099-alert-replay.md`), and in
  December the plan fee's daily rate changed at index 15, for the cycle that
  began on the 14th.
- **The turn itself, in UTC.** From 00:00Z on the 1st until that day's counter
  step, snapshots carry no `window_days`. The old month's last day drops out of
  the series, and the layer reads the day before it. From the step on, it reads
  day 1.
- **The bar moves with the median.** At 02:32Z 12-26 the median was $0.9666, so
  a day had to reach $2.90 to fire, not the $1.00 floor.

**What the money goes on, day by day (cc-487):**
`docs/audits/2026-12-26-vercel-credit.md`. Since 12-07 the spend follows the
requests that reach the site, at about 7 cents per 1,000. A stored service's `usd`
is projected: multiply it by `max(window_days, 7)` and divide by the days in the
month to get the month-to-date dollars.

Until cc-484 the rule ordered by the index: at 01:00Z 12-09 it read November's
day 29 ($0.3322) as the latest day, while December's day 8 stood at $0.8966
(cc-376).

Which day each bucket carries: a Pacific day's first snapshot (07:01Z) has the
day before, and its last (06:31Z the next morning) has its own.

```sql
WITH bucketed AS (
  SELECT id, ((fetched_at - interval '7 hours')::date) AS pac_day, fetched_at
    FROM public.platform_usage_snapshot WHERE fetched_at >= now() - make_interval(days => 14)
), c AS (
  (SELECT DISTINCT ON (pac_day) id, pac_day, fetched_at, 'last' AS side FROM bucketed ORDER BY pac_day, fetched_at DESC)
  UNION ALL
  (SELECT DISTINCT ON (pac_day) id, pac_day, fetched_at, 'first' AS side FROM bucketed ORDER BY pac_day, fetched_at ASC)
)
SELECT c.pac_day, c.side, c.fetched_at, (s.payload -> 'vercel_breakdown' ->> 'window_days')::int AS wd
  FROM c JOIN public.platform_usage_snapshot s ON s.id = c.id ORDER BY c.pac_day, c.side DESC;
```

The route's ack body echoes `cf_origin_requests_hourly`, `cf_security_level`,
`cf_mitigation_action`, `burn_rate_elevated` and `vercel_billable_overage_usd`
on every tick — the cheapest liveness check. Until FIX-1127 that body was
`cat`-ed into the GHA run log; now the tick is a Vercel cron, so read it from
the function invocation log (Vercel dashboard → Logs, filter on
`/api/cron/platform-snapshot`) or curl the route yourself with the `CRON_SECRET`
bearer.

#### The dollar figures changed meaning (FIX-1046)

**Vercel Pro is $20/month and that $20 buys $20 of included usage.** The
dashboard used to display the gross list value of all consumption — including
the subscription line and every within-allotment dollar — as money owed. On
2026-08-16 it read **$31.38/mo** when the true billable overage was **$0.00**
with **$8.62 of credit unspent**.

- `vercel.monthly_spend_usd` — **gross list value.** Unchanged, still the leading
  indicator, reconciles against the Vercel dashboard. Not money owed.
- `vercel.included_usage_usd` — consumption vs the $20 credit. **This is the %
  bar that means something.** Warns at 80%.
- `vercel.billable_overage_usd` — **the headline.** `max(0, usage − $20)`.

The $20 lives in `platform_limits` (`vercel.included_usage_usd.included_limit`),
so retuning the credit — or the page-me ceiling on `billable_overage_usd` — is an
`UPDATE`, not a deploy.

*Cycle-basis caveat:* the charges API is queried from the first of the calendar
month and the `Pro` line prorates over 31 days, so the projection is
calendar-month. The Vercel usage page separately describes an Aug 14 – Sep 14
cycle and nothing in the API discriminates between the two.

#### The Upstash allotment: its cycle, and the limiter's budget hold (FIX-1304, FIX-1313, FIX-1314)

**The cycle is the calendar month, UTC.** The vendor states no billing period;
the counter's own resets say the 1st. The limiter read healthy again at
2026-09-01T00:01:16Z (cc-229), and `total_monthly_requests` fell from 503,289
at 2026-10-31T23:31:07Z to 0 at 2026-11-01T00:00:58Z (cc-279). The 13th, the
anniversary of the database's `creation_time` that FIX-1089 anchored on,
passed twice with no reset (10-13: 499,686 → 499,693; 11-13: 282,419 →
283,768). `payload.cycles.upstash` is `upstashCycle()`
(`packages/db/src/billing-cycles.ts`), and the card tags it `(calendar)` with
those readings as its caveat. `payload.upstash.usage.created_at` is still
recorded; it is not the anchor.

**The hold.** Each snapshot tick writes one flag command to Upstash: a `SET
civitics:limiter:budget … EX 7200` while used ≥ `UPSTASH_LIMITER_BUDGET_PCT`
(default 70 %, so 350,000) of the vendor's cap, and a `DEL` otherwise. While
the flag is set, the edge limiter takes its per-instance memory path
(`apps/civitics/src/lib/ratelimit.ts`) and the probe records `budget_hold`.

**What "used" is (FIX-1313).** `total_monthly_requests` moves in 3 h steps,
about one minute past 01, 04, 07, 10, 13, 16, 19 and 22Z, plus 00Z.
`daily_net_commands` moves every tick. So the hold decides on
`max(counter, counter + daily's growth since the counter last moved)`, and
reads that growth from the last 24 h of `platform_usage_snapshot` (one
Postgres read per tick, no Upstash command). `payload.upstash.budget` carries:

| field | meaning |
|---|---|
| `used`, `used_pct` | the number the hold was decided on |
| `used_counter` | `total_monthly_requests` this tick |
| `used_estimate` | counter + daily's growth since its last move; `null` on basis `counter` |
| `basis` | `estimate` (the normal case) or `counter` |
| `estimate_note` | why there was no estimate; `null` on basis `estimate` |

- **Reading it:** `used_estimate − used_counter` is how far the counter is
  behind. It is near 0 just after a 3-hourly move and largest just before
  one. Replayed over 10-14 → 11-14, the estimate always ran slightly low (by 68
  to 2,273 commands) and never high (`docs/audits/2026-11-09-upstash-spend-census.md`
  §15).
- **The fallback.** `basis: counter` means the hold read the counter alone,
  which is the pre-FIX-1313 behaviour. `estimate_note` names the cause, as one
  of `history read failed: …`, `fewer than two prior ticks (n)`, `newest prior
  tick is N min old (> 90)` or `no counter move in the window (n prior ticks)`.
  An occasional one after a missed tick is expected. A run of them means the
  history read is failing; read the snapshot route's log line `[upstash] budget
  … basis=counter estimate_note=…`.

```bash
node scripts/db-query.mjs --prod "SELECT fetched_at, payload->'upstash'->'budget' AS budget, payload->'cycles'->'upstash'->>'label' AS cycle FROM platform_usage_snapshot ORDER BY fetched_at DESC LIMIT 6"
```

### pg_cron background-worker capacity (FIX-1022)

**`job startup timeout` is a failed CONNECTION, not a missing worker slot.** With
`cron.use_background_workers = off`, pg_cron never requests a background worker:
it opens a libpq connection per firing inside a ~10 s window, and under I/O
pressure the postmaster cannot fork and finish the handshake in time (playbook D1).
FIX-1022 raised `max_worker_processes` 6 → 12 on the slot theory; FIX-1072's census
refuted it (non-client backends peaked at 8 of 12, no pool competing). Raising
`max_worker_processes` is a non-remedy — `docs/audits/2026-08-20-fix1069-ec-incremental-windowing.md` §6.

**Applying a Supabase Postgres config override:** `supabase --experimental
postgres-config update --no-restart` stores the value but never renders it, and a
plain restart does not pick it up — delete the key, then set it. Verify with
`SELECT name, setting, source FROM pg_settings WHERE name = '…'` (expect
`source = configuration file`). An override persists across compute resizes and
does not re-derive: re-check it after any resize.

- **`delete` restarts too** unless it carries `--no-restart` (CLI 2.78.1
  `postgres-config delete --help`). When the key is not an override yet, pass
  `--no-restart` on the delete so the update is the one restart.
- **`shared_buffers` (FIX-1379, cc-255):** 256 MB → **128 MB**, set at Craig's
  planned restart on Wed 11-04 evening PT (11-05 UTC), so §Prod restarts holds
  the instant. Before that, 256 MB came from Supabase's generated
  `generated-optimizations.conf`, not an override, and the override list was
  `max_worker_processes = 12` alone. The revert is
  `scripts/fix1379-revert-shared-buffers-256.md`. The 11-05 result:
  `pg_settings` reads 16384 × 8 kB from
  `/etc/postgresql-custom/custom-overrides.conf`, and `postgres-config get`
  lists `max_worker_processes 12` and `shared_buffers 128MB`.

### Prod restarts

`pg_postmaster_start_time()` is the record. A restart is CLEAN when
`pg_stat_statements_info.stats_reset` does not move across it, and UNCLEAN
(crash recovery) when it does. Playbook D13 has what each kind keeps.

| instant (UTC) | kind | cause | downtime |
|---|---|---|---|
| 2026-08-31 23:01:12Z | project restart | cleared the front-door wedge (FIX-1130) | — |
| 2026-10-08 23:42Z | — | not recorded here (the memory census names the instant, §M1) | — |
| 2026-10-25 13:25:53Z | **unclean**, crash recovery | the swap-ceiling wedge | cc-250 §2 has the timeline |
| **2026-11-05 01:59:17Z** | **clean, planned** | lever 7: `postgres-config update --config shared_buffers=128MB` (FIX-1379, cc-255) | **≤ 9.2 s**: the update call ran 01:59:11.8 → 01:59:15.7Z; the new postmaster started 01:59:17.4Z; the first 15 s poll (01:59:21Z) answered with the new start and `128MB`, so no refused connection was ever observed |

**The planned-restart recipe** (cc-255; `scripts/fix1379-revert-shared-buffers-256.md`
is the same steps):
1. The (d′) STOP row must be clear: fewer than 3 `job startup timeout`s in the last 60 min, a named status pair not counted (PROMPT_TEMPLATE, FIX-1377; narrowed by cc-390).
2. `platform_dials.pause = true`, then wait for `live` `[]` and no running row.
3. The before-reads.
4. The config change. The CLI call returns before the restart completes.
5. Poll `pg_postmaster_start_time()`.
6. The after-reads.
7. If `prod session held:` rows remain, a `--hold-seconds 5` claim sweeps them.
8. `pause = false`.

On 11-05, pause → unpause took 2 min 48 s (01:57:46 → 02:00:34Z). The
FIX-950 claim does NOT survive the restart: its backend gets `57P01`, and that
day the process exited with its six guarded holds still set. `pause` is what
holds the dispatcher across it.

Since FIX-1387 (cc-265) a `57P01` releases. The lock client's `error` event
clears that claim's holds and label on a fresh connection, retrying for up to
60 s, and the process exits 1 with one line naming the SQLSTATE. A claim whose
hold the ticker finds gone takes the same path. The proof so far is local: a
real `pg_terminate_backend` on the lock's backend. The next planned restart is
the prod receipt, and step 7's sweep stays the manual net.

M4′ read at 46.6 h (cc-263): all five census numbers better, the floor ~50 MB
lower and re-formed within the hour, MemAvailable flat, the creep still open
(census §M4′).

The 7-day curve (cc-271, FIX-1379) is a least-squares fit over the daily swap
values in `dispatch_log.box`. The daily **min** rose **+0.29 MB/day** over
11-06 → 11-12 (n 7), against +3.42 over 10-26 → 11-04 (n 10). The **p50** rose
+2.57 against +3.75, and at that rate it reaches 1,018 MB at uptime day ~231.
The daily max fell (−0.82). 11-08 (a drop night) and 11-09 (the stall) are
over-sampled, and the rows are arms and box skips, not a uniform clock.

`pg_buffercache` is installed (FIX-1389, cc-264), so an M4-class pool read is a
plain `SELECT` from `extensions.pg_buffercache`. Rule 429's rolled-back
`CREATE EXTENSION` is retired.

| read | uptime | usagecount 0 / 1 / 2 / 3 / 4 / 5 (% of 16,384) | dirty | top relation |
|---|---|---|---|---|
| 11-07 06:29:03Z (cc-264, post-install) | 52.5 h | 26.1 / 7.0 / 10.1 / 6.8 / 6.1 / 43.9 | — | — |
| 11-10 01:32:54Z (cc-266) | 119.6 h | 20.3 / 35.8 / 6.8 / 2.1 / 1.2 / 33.7 | 77 | financial_entities 5,204 (99.9 % at ≤ 1, just vacuumed) |

### Dashboards

| Service | URL |
|---------|-----|
| Supabase project (Pro) | `supabase.com/dashboard/project/xsazcoxinpgttgquwvuf` |
| Vercel deployments | `vercel.com/civitics-platform/civitics` |
| Platform dashboard | `civitics-civitics.vercel.app/dashboard` (admin controls gated by `ADMIN_EMAIL`) |
| Claude diagnostic snapshot | `civitics-civitics.vercel.app/api/claude/snapshot` |

---

## Moderation

The admin's queues are the **Content Moderation** card on `/dashboard`
(`ModerationSection.tsx`), visible only when the signed-in email equals
`ADMIN_EMAIL`, backed by `/api/admin/moderation` (`docs/API.md` §Internal /
admin). Four queues: Comments, Promotion, Disputes, Data flags.

### Data flags (FIX-401)

A **data flag** is a reader saying a record is wrong — "Something here is
wrong", "Out of date", "No source shown", "Name is misspelled", "Something
else" — through the "Flag this data" control beside the source badge on the
official, proposal, donor and institution (agency / governing body) pages and
in the explorer's detail rail. It is entity-level, sign-in only, and never
shown publicly: no count, no badge change; the flagger sees only "Flagged ·
thanks". Rows land in `public.data_flags` via `POST /api/data-flags`.

- **The cap:** 20 flags per user per rolling 24 hours. The table's BEFORE
  INSERT trigger `data_flags_daily_cap` counts on `(flagger_user_id,
  created_at DESC)` and raises `53400`; the route answers 429 and records a
  `cap_hit` abuse event. It is in the trigger, not only the route, because
  the insert-own RLS policy lets a signed-in user insert straight through
  PostgREST. That direct path is column-scoped: it cannot set `created_at`,
  a resolution or a classification. The repeat of an (entity, user, reason)
  is a no-op, even at the cap.
- **The queue:** Dashboard → Content Moderation → **Data flags**,
  Pending / Resolved. Pending is `admin_resolved_at IS NULL AND
  (classification IS NULL OR classification_confidence < 0.8)`. Each card
  shows the reason, the entity's name and a link to its page, the comment,
  the flagger's display name and the age. **Valid / Invalid / Duplicate /
  No action** stamp `admin_resolved_at`, `resolved_by` and `resolution`.
  Resolving does not change the data: a Valid flag is a pointer to the fix,
  which goes through the pipeline or a migration as any other correction.
- **Unwritten columns:** `classification`, `classification_confidence` and
  `auto_resolved_at` are slots for a future auto-moderator. Nothing writes
  them; until something does, every unresolved flag is pending.
- **Promotion:** `promote_candidate_to_elected()` does not move
  `data_flags` yet (FIX-1427). A flag on a promoted-away official keeps the
  retired id: its link still lands through `official_redirects`, and the
  card shows "(name not found)".
- **Reading it from SQL:** `node scripts/db-query.mjs --prod "SELECT
  entity_type, reason, count(*) FROM data_flags WHERE admin_resolved_at IS
  NULL GROUP BY 1, 2"`. The RLS / CHECK / cap proof is
  `supabase/tests/verify_fix401.sql` (`--local --file`, rolls back).

---

## Troubleshooting

### Site Down / Timeouts

1. **Check if Supabase is paused** — Supabase Dashboard → project may show "Paused"
2. **Check Supabase over limits** — egress tab in dashboard
3. **Check active DB connections:**
   ```sql
   SELECT count(*) FROM pg_stat_activity;
   -- Should be < 10 at idle
   ```
4. **Restart DB if stuck:** Supabase Dashboard → Settings → Restart Database
5. **Set kill switch while investigating:** Set `SUPABASE_AVAILABLE=false` in Vercel to stop burn

### Build Failing on Vercel

- Always run `pnpm build` locally first — a local passing build = no Vercel failure
- TypeScript errors are the most common cause — Vercel uses strict mode
- `generateStaticParams` rules (from `CLAUDE.md`):
  - Must use `try/catch` and return `[]` on any error
  - Must use `Promise.race` with 5s timeout
  - Must limit to 50 rows max
  - Must use publishable key only (never `createAdminClient`)
- Check for `export const dynamic = "force-dynamic"` on any route using `createAdminClient()`

### Hydration Errors

Always caused by `new Date()` or browser APIs rendering in Server Component context.

**Fix:** Move to `useEffect` or add `suppressHydrationWarning` to the element.

```tsx
// Wrong — causes hydration mismatch
<span>{new Date().toLocaleDateString()}</span>

// Right — suppress or use useEffect
const [date, setDate] = useState('');
useEffect(() => setDate(new Date().toLocaleDateString()), []);
```

### Pipeline Crashes (Windows)

**Symptom:** Exit code `3221226505`

**Cause:** Windows/Node libuv teardown issue

**Fix:** Ensure the pipeline's entry point calls:
```ts
main().then(() => setTimeout(() => process.exit(0), 500));
```

### Egress Spike

1. Check `data_sync_log` for recent pipeline runs (look for large `estimated_mb` values)
2. Check `platform_usage` table for current egress estimate
3. Kill any running pipelines
4. Close Supabase Studio browser tabs (each tab auto-refreshes and runs queries)
5. If near limit: pause Supabase project and set `SUPABASE_AVAILABLE=false` in Vercel

### `supabase db reset` Fails

Run `supabase migration list --local` to check for gaps or duplicates in migration numbers.

Known history: migration `0008` was duplicated and renumbered `0021`. If you see state errors, this is the likely cause.

### `supabase start` Fails — Port 54322 Blocked (Windows / Hyper-V)

**Symptom:** `supabase start` fails with:

```
failed to start docker container: Error response from daemon:
  ports are not available: exposing port TCP 0.0.0.0:54322 -> 127.0.0.1:0:
  listen tcp 0.0.0.0:54322: bind: An attempt was made to access a socket
  in a way forbidden by its access permissions.
```

**Cause:** Windows reserves dynamic port ranges for Hyper-V; the reservation pool sometimes includes port 54322 (Supabase's local Postgres port).

**Diagnostic** (PowerShell):

```powershell
netsh interface ipv4 show excludedportrange protocol=tcp
```

If 54322 falls inside one of the listed ranges (e.g. `54255-54354`), Docker cannot bind it.

**Durable fix** (run once as administrator; persists across reboots):

```powershell
netsh int ipv4 set dynamicport tcp start=10000 num=1000
```

Shifts the OS dynamic-port range to 10000–10999 so future boots won't generate 54xxx exclusions.

**Important:** the dynamicport change does NOT release exclusions that HNS / Docker Desktop have already allocated in the old range. `net stop winnat / net start winnat`, `net stop hns / net start hns`, and Docker Desktop restarts all fail to flush them. **A full Windows reboot is the only reliable way to clear stale exclusions.** The dynamicport change makes the fix permanent post-reboot.

**Fallback while waiting to reboot:** schema changes can still ship via `pnpm db:push:prod` against prod (never `--linked`, FIX-392). The commit trailer becomes `Verified: prod` instead of `Verified: local + prod` — see root [CLAUDE.md](../CLAUDE.md) §FIXES Workflow for the trailer convention.
