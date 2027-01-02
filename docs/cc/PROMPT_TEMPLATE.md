# CC prompt template + standing rules

The shape every Cowork prompt has, and the rules every prompt currently restates
in full. Cowork writes the **deltas**; CC reads the rules from here. A rule
change is one edit to this file instead of a thing to remember next time.

Filed as FIX-1175, alongside `/cc <n>` and `pnpm cc:verify`.

---

## The invariant sections

A prompt is these, in this order. Anything a prompt does not say is governed by
the checklist below.

0. **Front matter** (FIX-1242, from cc-171) — a YAML block at the very top of
   the file, read by `pnpm cc:prompt <n>` with the same parser `cc:verify`
   uses. It is data about the run, not instructions:
   ```yaml
   ---
   cc: 171                    # MUST equal the filename's number — /cc aborts otherwise
   lane: hygiene              # one of cc.config.json's lanes (below)
   project: cc-loop           # optional; MUST name docs/cc/projects/<slug>.md
   when: any                  # optional; see "when:" below
   attended: unattended-ok    # optional; supervised | unattended-ok
   posture: code-only         # optional; code-only | prod-reads | prod-writes
   concurrent_with: [168, 170]  # optional; cc numbers that may be in flight
   kind: prompt               # optional; from cc-525, for the CC runner; prompt | fix | step, absent means prompt
   fix: FIX-1591              # optional; from cc-525, for the CC runner; required with kind: fix, only there
   step: s3                   # optional; from cc-525, for the CC runner; required (with project:) with kind: step, only there
   desk: ops                  # optional; from cc-525, for the CC runner; one of cc.config.json's desks (ops | app | runner)
   ---
   ```
   **`kind: fix`** is a stub (cc-530): one open FIX, run from its own bullet
   under the contract in [DIRECT_FIX.md](DIRECT_FIX.md). `pnpm cc:stub fix <FIX-id>
   [--desk <desk>]` writes it; nobody writes one by hand. `kind: step` is not
   built yet, and `/cc` stops at one. A stub takes the next free cc number, so
   number a prompt with `pnpm cc:prompt --claim`, never from a handoff: it clears
   every prompt, every `cc-<n>.*` file and every report on `origin/main` (cc-536).

   **`desk:`** names the Cowork desk that reviews the report. The CC runner says
   when a desk has a review due, and groups what has no `desk:` as `none`
   (cc-534). Work on the runner itself, its guard and its hooks carries
   `desk: runner`.

   **`when:`** has six forms. Every instant must carry a zone (`Z` or
   `±HH:MM`); a zoneless one is refused, because it would shift by the
   writer's offset.

   | form | meaning | card pill |
   |---|---|---|
   | `any` | no constraint | `any time` |
   | `2026-10-01` or `2026-10-01T16:30Z` | runs then | `runs Thu 10-01 16:30 UTC` |
   | `after 2026-09-29T16:30Z` | not before this; open-ended after it (FIX-1243) | `runs after Tue 09-29 16:30 UTC` |
   | `after cc-317` / `after cc-317, cc-303` / `after cc-317, 2026-11-26T04:00Z` | once every named prompt has a report, and not before the instant if one is given — at most one (FIX-1451) | `waits on cc-317`, then `ready since Thu 11-26 01:12 UTC` |
   | `2026-10-01T23:15Z..2026-10-02T03:30Z` | a bounded window (FIX-1243) | `window Thu 10-01 23:15–03:30 UTC` |
   | (absent) | nothing drawn | — |

   **A `when:` is a condition, never an estimate — name the prompt a run
   waits on; write an instant only for a timed receipt or a span that must be
   avoided (Craig, 2026-11-25).** A dependency is met when its
   `docs/cc/reports/cc-<n>.md` exists (the checkout's, else `origin/main` as
   last fetched); whether it did what this prompt needs stays a Phase 0 read
   with a STOP row. `pnpm cc:prompt <n>` prints the status as `when_status`;
   `--start` refuses a prompt that is not ready (a dep with no report, an
   instant still ahead, a window not open or already closed), and `/cc` stops
   there unless Craig says `/cc <n> anyway`. The list form needs no quotes —
   the one reader keeps a plain scalar's commas.

   When `.claude/board.local.json` names a `tz`, the pill adds the local time.
   A `posture: prod-writes` card also reads "needs a supervised slot" and
   names the next supervised window. When two prod-writes prompts' windows
   share a UTC day, both cards carry a ⚠ chip and the header counts them. One
   prod-writing session at a time is still a human rule (rule 180); the board
   only shows the overlap.

   **The lanes**, one line each:
   - `ops` — pg_cron, vacuum, paced runners, gates, receipts, box sizing.
   - `fec` — FEC/USAspending coverage, rollups, industry and NAICS tags,
     official↔candidate binding.
   - `app` — pages, auth/grants, desk, dashboard UI.
   - `hygiene` — lint, CI, docs, cost/billing observability, the CC loop's own
     tooling.
   - `design` — Cowork-owned design notes not yet prompts. A plan-step lane
     only: no prompt or report carries it.

   `/cc` copies `lane` and `project` into the report verbatim, and writes the
   report's `owed:` from the prompt's Verification section. `cc:verify` FAILs a
   report whose lane is not in the list, whose project names no plan file, or
   whose `owed` entry is malformed; `lane` is required on reports from cc-172.
   Reports before cc-172 carry no lane — `docs/cc/lanes-backfill.json` places
   cc-162…170 for the board, and nothing is back-filled earlier.

   **Plan files** (`docs/cc/projects/<slug>.md`) hold a multi-prompt
   initiative. Their front matter is `slug`, `title`, `lanes`, `status`
   (`active | planned | done | archived`), `plan` (the name of Cowork's
   design note), an optional `goal:` and `steps:`, followed by free prose.
   `steps:` is a block list of
   `{id, kind: cc|design|receipt|op|decision, ref, title, after?, done?}`.
   A prompt joins a project by naming it in `project:`. Three rules (FIX-1243):
   - `goal: "P1 · Infrastructure"` puts the tile under that phase's
     PHASE_GOALS.md header, together with the header's own `~NN%`. The text
     after `P<N> · ` must be a `### ` group under that phase, or the tile gets
     a lint line. Nothing derives checkbox state.
   - A plan whose steps are all done counts as **done**, whatever `status:`
     says; a lint line flags the disagreement. It collapses into the one
     `done:` row, which `pnpm board --projects all` expands.
   - `status: archived` hides the plan, and the board keeps a count.

   **The board.** `pnpm board` renders all of the above from the tree alone,
   into `<boardDir>/board.json` and `index.html` beside the prompts. The page
   has a projects strip grouped by phase, an 8-column UTC week and the lanes.
   Each lane ends with its **backlog row**: the open 🔴/🟠 FIXes in that lane
   that no plan step or in-window card already names. A full-width **bugs**
   row follows the lanes.
   - Prod state comes from the latest committed `docs/receipts/<day>.json`,
     labelled with the time it describes. The board never opens a connection.
   - Cron and nightly sizes come from the newest 14 receipts files, and a
     banner flags one older than 30 h.
   - `/cc` runs the board at the end of Step 4. It is never committed, because
     it writes outside the repo.
   - `docs/cc/README.md` lists every file in the loop.

   **Supervised windows are local.** The week's per-day footer, meaning the
   hours someone is at the keyboard to supervise a landing, comes from
   `.claude/board.local.json` in the primary checkout. That file is untracked by
   construction (`.gitignore` excludes `.claude/*`), and
   `docs/cc/board.local.example.json` shows its shape with placeholder times.
   It stays out of the repo for two reasons. Someone's working hours are not
   project state, and a committed copy would be stale the first week they
   changed. Without the file, the board simply draws no footer row.
1. **Header** — what it is, when it runs, what it must not run concurrently
   with, and the one-line posture: code-only, or which prod contact is
   sanctioned. **Never type its time** (cc-551): write `{{now}}`, in a
   `Revised in place at` too, and run `pnpm cc:prompt --stamp <n>` when the
   prompt is finished. Stamp last: `cc:prompt <n>` gives a problem while a
   `{{now}}` is there, and the runner starts no prompt with a problem. One in
   backticks or in a code block is text.
2. **Design of record** — the Cowork doc this implements, and the standing
   instruction: *where the tree contradicts the doc, STOP that item and report.*
3. **Phase 0 — reads before any edit** — numbered, each one a question with an
   answer that goes in the report. The measurement the build rests on is stated
   here with its expected value and an explicit STOP if it does not hold.
4. **Prod access — stated once** — `None.` or exactly what is sanctioned. Never
   spread across items.
5. **Decisions** — the design's decisions by letter, so the build can cite them.
6. **Items / commits** — one section per commit, in landing order, each naming
   its `Fixes:`/`Closes:` trailer or explicitly having none.
7. **FIX bookkeeping** — what closes, what gets filed, what gets appended.
8. **Out of scope** — the things a reasonable reader would otherwise fold in.
9. **Verification** — per commit, with named commands and expected values.
   State every owed receipt in the `owed:` shape —
   `{fix: FIX-NNN, what: "<one line>", after: <date or zoned ISO instant>}` —
   so `/cc` copies it into the report mechanically.
10. **Autonomous loop** — order, and the conditions that stop it. Every loop
    carries the ratified permission-prompt reading (cc-174, FIX-1250): **any
    permission prompt — log the exact command, stop THAT command, carry on if
    the item can complete without it, and flag the reading in
    `stopped_items`.** It replaces the older "any permission prompt (log the
    exact command, STOP)", which read as stopping the whole run.
    **An unattended run** (started by the CC runner with its profile) cannot
    do these; a prompt marked `unattended-ok` asks for none of them:
    - **No prod write path:** no migration push, `--yes-i-mean-prod`,
      `--allow-prod`, `.env.local.prod` in any form, or non-local `psql`.
    - **No untimed prod read:** `db-query.mjs --prod` carries `--timeout` on
      the command itself.
    - **No `:prod` package script,** nor a `:ci` one that names the prod file.
    - **No MCP tool.**
    - **No workflow but `gh workflow run tests.yml --ref <branch>`,** and no
      other `gh` verb that writes; `gh api` only reads.
    - **No tool that starts a session or a schedule.** A subagent is fine: its
      commands meet the same guard (cc-529).
    - **No `claude` but `--version` and `--help`,** and no `cc:runner` but
      `status` and `sessions`.
    - **No `cc:stub`:** Craig or a review tags a FIX, never a run (cc-533).

    Every `ask` rule is a deny too. A denied command follows the same reading:
    stop THAT command, carry on, name it in `stopped_items`, and do not reach
    the same end another way. One that only wrote text into a file is not a
    stop: write the file with the file tool and do not list it.
11. **After-commit report** — the front matter (see `.claude/commands/cc.md`:
    the FIX-1175 fields plus `lane`, `project` and `owed` from §0 and §9) plus
    the prose sections this run should answer.

---

## Standing rules checklist

CC reads this before starting. Root `CLAUDE.md` carries the rules every session
needs; this checklist is what a `/cc` run needs on top. Where a rule lives in
root, the checklist points at its heading (`→ CLAUDE.md §…`) instead of
restating it. Each line is a rule that has cost a real session.

### FIX bookkeeping

- → `CLAUDE.md` §FIXES Workflow (derived status, append-only files, one-line
  trailers, when `fixes:sync` runs). The trailer vocabulary below lives only here.
- **`Fixes:` only on the commit that lands that FIX's own close.** Not on a
  follow-up, not on a docs commit that mentions it.
- **`Closes:` for an administrative closure** (recognised / superseded /
  redirected / no-op), paired with the matching `Verified: closes-as-*`.
- **`Reopens:` for a regression the commit itself discovered**; otherwise
  `pnpm fix:reopen FIX-NNN --note "…"`. Both append to `done.log`; neither
  touches FIXES.md.
- **Never write the literal `Verified:` in a commit BODY** — only in the trailer
  block. A wrapped prose line beginning with a trailer key has shadowed the real
  trailer before (FIX-465).
- **Real ids at filing time.** Never a `FIX-<letter>` placeholder in a diff.
- **Every filing names its lane.** `pnpm fix:add … --lane <lane>` is required
  (FIX-1243). The lane is one of `cc.config.json`'s `lanes`, and it is written
  as a `<!--lane:X-->` marker after the id marker, on the same line. It is
  usually the prompt's own lane. A bullet with no marker is placed by its
  `## ` section through `sectionLanes`; the BUGS section maps to the board's
  `bugs` row. Never retrofit a marker onto someone else's bullet; Craig may
  hand-add one.
- **One line per bullet.** `fix:add --body` takes a single line — a newline
  truncates it, and bash eats backticks.

### Git and landing

- → `CLAUDE.md` §Deployment (no commits on the primary checkout, one worktree
  per FIX, ff-only landing to `main`, the pre-push hook, the git identity).
- Create the worktree before `cc:prompt <n> --start` and run that from inside
  it, so the marker names the slot. `/cc` Step 4 tears
  it down after the report push with `pnpm session:worktree:done <slot>` (it
  deletes the remote branch too when every commit on it is on `main`), run
  from the primary checkout in a tool call that STARTS there (a `cd` in the
  same command still EPERMs). That is the sanctioned teardown of a merged tree
  and needs no approval. A failure is reported as `worktree LEFT: <slot> —
  <reason>`, never retried with `rm` (cc-190). A session told not to return to
  the primary checkout leaves its tree the same way, in the prose and not in
  `stopped_items`: the next run's `pnpm session:worktree:sweep --apply` takes
  it (FIX-1593). A run the CC runner started ends at `cc:prompt <n> --done`, with
  no board and no teardown of its own: the runner does both (cc-534).
- Never `--amend`, never `--no-verify`, never force-push.
- **Every push to main goes through the pre-push hook's `session:held` gate**
  (FIX-1250). The hook reads `prod_session_state()` through the primary
  checkout's `.env.local.prod` and `held=true` REFUSES the push — so does an
  unreadable state; wait and retry. Never `--no-verify`, never the
  `CIVITICS_SKIP_HELD_GUARD` escape (it exists for a checkout with no prod DSN
  and is never set by a prompt). `pnpm session:held` prints the one line by
  hand: `held=<bool> reason=… claimant=… claimed_at=… expected_minutes=…
  live_writers=<n>`, exit 0 free / 1 held / 2 unreadable. It steps aside under
  `GITHUB_ACTIONS`, where the nightly pushes its receipts.
- Commit trailer block, verbatim, at the end of every commit:
  ```
  Co-Authored-By: Claude <model> <noreply@anthropic.com>
  Claude-Session: <the session URL from the prompt>
  ```

### Database

- → `CLAUDE.md` §Active environment check and §Database (the active-DB check,
  `pnpm db:push:prod`, `db-query.mjs`, the `statement_timeout` rule) and
  §Data-state changes (per-environment runs, the vacuum tail).
- A migration on disk rides the next push. Before `pnpm db:push:prod`,
  `supabase migration list` and confirm the pending count is exactly what you
  expect.
- For a `/cc` run, "explicit confirmation" of destructive SQL against Pro means
  the prompt names it.
- **The dispatcher's bodies** — what a dispatcher prompt's read 2/3 pins, from
  cc-435 on (2026-12-18 06:47:08Z, FIX-1521 `20261218001000`; the other three from cc-267,
  2026-11-11 01:10:43Z, FIX-1398 `20261111001000` + FIX-1392
  `20261111003000`): `md5(prosrc)` of `dispatch_one_unit`
  **`e5fa4a400dffff3b0eb0a0a4c63d68b7`** (a succeeded reap of a `dead_tuples`
  row stamps `pipeline_state` `vacuum_left:<job>`; a row whose stamp reads over
  its line waits for its floor until a later vacuum of any kind; a request
  still arms it — OPERATIONS §Every VACUUM row is dispatched;
  `af6f430d6bfe9805eed5a14e2ca837fa`, cc-360's — a `dead_tuples` row is due on
  a `vacuum_request:<job>` key; the census maps a running row by
  `anchor_cadence` and a running statement by `unit_call` — is now only
  `scripts/fix1521-revert-dispatch-one-unit.sql`'s target, the second of two
  after `scripts/fix1521-revert-odr-row.sql`;
  `d0f5bf5b59120716ab15e73c805435d2`,
  cc-318's — step 3b ends a one-row GHA workflow on its own row and reaps a
  stranded run at its budget — is now only
  `scripts/fix1484-revert-dispatch-one-unit.sql`'s target, the last of four, pace →
  dials → bodies → dispatcher (OPERATIONS §The crawl's pace), run only after
  FIX-1521's two;
  `1f001294265b03c09db34aa47311954c`,
  cc-303's — the dispatcher's own hold, step 4b, and the restarted-run reap — is
  now only FIX-1454's revert's target, `scripts/fix1454-revert-gha-one-row-reap.sql`,
  run after the row revert `scripts/fix1455-revert-crs-summaries-row.sql`;
  `142869d4f55f8eae73c7dd49ceae4b7a`, cc-292's, only FIX-1444's,
  `scripts/fix1444-revert-dispatcher-hold.sql`; `d6a9073bcc4d9084b9d7994324a89b18`,
  cc-254's, only FIX-1421's, `scripts/fix1421-revert-reap-close.sql`). From
  cc-318 the pick loops **36 eligible rows** (35 + crs-summaries, a
  `stale_after 2 hours` github_actions unit). **A held tick reads `skipped` /
  `hold: <kind> until <instant> (<set_by>)`, not `box: …`**: a reader that
  takes every `skipped` row for a box skip miscounts from cc-303 on
  (OPERATIONS §The dispatcher's own hold) /
  `get_dispatcher_status` **`d6bb02aab3eb8c9625275227f564c5c9`**
  (`4c30523742e280a4b48ea2ec390654d6` fix1354 → the io block) /
  `box_is_saturated` **`b05961ca6d1cf7e56874071bfe334da1`**
  (`ac8dbcddf71978e73d28c999433156b7` fix1354 → `aaf6cc6552df532eff4a9b21e9780670`
  fix1375's rung → the hold at any mirror age) / `prod_op_gate`
  **`70a799ab3df2484fc424fe2762ffa797`** (`1d3507cd4b71439f0cfff51cde49b9d8`
  fix1342 → `6488601cf8c09287d540989c0e0fd074` fix1377 → the same hold). Not
  pins, but read the same way: `record_box_health_mem`
  `5cc93c2ade0f9f6008154e3ffbf5276c` (was `de9ebee7…`). Older migrations assert
  the old md5s in their read-backs; they are history, and a clone test re-applies
  them through `withCurrentPins()`, so a new pin move adds a line to `PIN_LINEAGE`
  (`packages/data/src/__tests__/lib/migration-text.ts`); a cron MOVE that older
  read-backs assert against adds a line to `MOVED_LINEAGE` beside it (cc-267,
  officials). `dispatch_one_unit`'s `d6a9073b…` held from cc-254 (2026-10-29
  00:18:16Z, FIX-1361 `20261029000000`, cc-253) to cc-292, `142869d4…`
  from cc-292 (2026-11-18 04:13:03Z) to cc-303, and `1f001294…` from cc-303
  (2026-11-26 03:47:24Z) to cc-318, `d0f5bf5b…` from cc-318 to cc-360, and
  `af6f430d…` from cc-360 (2026-12-05 01:12:22Z) to cc-435 (2026-12-18
  06:47:08Z).
  Lineage: `64c8271e7601095d275c68eff5187931` (FIX-1354
  `20261027000000`, cc-251) is now only FIX-1361's revert target
  (`scripts/fix1361-revert-dispatcher-anchor-rung.sql`); the N2 pair
  `7b4e3f66105a49d030c41539e4cd2d56` / `2716fcca9ba97b683963cd499bc78136` and
  the box body `494240af…` only FIX-1354's
  (`scripts/fix1354-revert-box-gate-memory-rules.sql`).
- **A clone case's result depends only on rows its own transaction wrote**
  (cc-369): not on the clock against rows a rehearsal left, not on a runid the
  scheduler can take, not on which of the clone's cron jobs is live that second.
  Receipts: `dispatcher-r16` clone F deletes the pipeline's rows in its windows
  before its base read; `dispatcher-r18` / `-r17` give a synthetic
  `cron.job_run_details` row the file's own runid (≥ 9 × 10⁹), never
  `max(runid) + 1` (postgres has no USAGE on `cron.runid_seq`);
  `dispatcher-r11` narrows `job_registry` to its own rows before a tick, so
  step 5's census maps nothing else. `dispatcher-r13` / `-r14` delete the
  pipeline's `data_sync_log` rows before they plant a rate verdict (cc-373:
  r13 leaned on a 09-07 clone row and went red the day it left the 90-day
  window), and a clone before / after read leaves out
  `rollup_watch_overrides.updated_at`, which `prod-session.test.ts`'s real
  claim re-stamps by design. Never stop, pause or wait on the scheduler.
- **A migration that asserts a `rollup_watch_overrides` row runs under the
  gate's own session hold** (cc-253). `session:wait-for-gate`'s claim holds
  every guarded pipeline for its span (`setGuardedHolds`, hold_reason
  `prod session held: …`). So a guard of the form `held_since IS NULL` refuses
  inside every gated push, and the clone rehearsal cannot see it because no
  claim runs locally. Accept `hold_reason LIKE 'prod session held: %'`
  alongside NULL / NULL, and rehearse the file under an injected session hold.
- **The N2 pair, as it was** — from cc-244 on (2026-10-23, N2 `20261023000000`,
  cc-243): `md5(prosrc)` of `dispatch_one_unit`
  `7b4e3f66105a49d030c41539e4cd2d56` / `get_dispatcher_status`
  `2716fcca9ba97b683963cd499bc78136`. The B1 pair
  `cfc9ed48517cd7de6fa76cf807dd1f37` / `1cf4b7745f4c89ce978935648c87c92b` is
  now only the N2 body revert's target (`scripts/fix1336-revert-dispatcher-n2.sql`);
  the M1 pair `98660b34…` / `4c9d0eb0…` only B1's
  (`scripts/fix1329-revert-dispatcher-b1.sql`). N2 also moved `prod_op_gate`
  (`e3e543cd9a30a4b0dca2b52b159410a0` → FIX-1342 `20261025000000`
  `1d3507cd4b71439f0cfff51cde49b9d8` (cc-247)) and `run_entity_connections_rebuild`
  (`3315486c187ce91ae80a33837b72dbc8`), which cc-360 moved to
  `c7d7bacc253e50a7e18e4b33fc7bb6aa` (FIX-1484 file 2, `20261203003000`, with
  `crawl_gate` `9c1c1efb…` → `449f0739f88bc3906336600d23959c3e`) and cc-384 to
  `9f795bfc94c13afdf67f2ad624f5b4f8` (FIX-1493 file 1, `20261208002000`);
  `c7d7bacc…` is now only `scripts/fix1493-revert-body.sql`'s target, and
  `3315486c…` only `scripts/fix1484-revert-crawl-bodies.sql`'s.
- No heavy prod rebuilds or MV refreshes during Craig's active hours.

#### Drain-and-wait before any second prod op

A supervised landing does not end when its transaction commits. It ends when
the derived work it created has drained and the box is back where it started.
So a prompt that lands a second prod op after a first one states these gates,
and **states each as a number WITH the time it was read** — a gate with no
timestamp is an assertion, not a reading, and every figure names its instrument
and its database.

**Which class is this op?** (FIX-1342, cc-247, on the cc-242 census.)

| class | what | gate | window |
|---|---|---|---|
| **P — push** | `db-push-prod` of DDL / `CREATE OR REPLACE` / row `UPDATE`s on registry, cron, dials or `pipeline_state`; expected wall < 60 s; no rewrite, CONCURRENTLY, VACUUM or MV build | `held=false`, then from the PRIMARY's `packages/data`: `pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "…" --then "node ../../scripts/db-push-prod.mjs --workdir ../.."` (the poll and the max keep the wait inside the Bash tool's 10-min limit) (`prod_op_gate(60)`: (a)'s three phase states, (b), (d), (e), (f); the census); the dry run first. Start the gated command at `:17–:24` or `:47–:54`. After a status pair at `:01` / `:31`, (d) has opened by `:12` to `:14` (cc-389: three at `:12`, one at `:14`; a `:02` / `:32` watchdog run over 1.0 s closes it to `:12` / `:42` about one run in ten, pair or no pair); and a gate wait launched in the first two minutes of a quarter hour is moved 90 s at a time by the census pacer (`paceOffQuarterHour`; cc-391 waited 177 s from `:15:11`) | none — the first open gate |
| **B — bulk op** | a data set, CIC / DROP CONCURRENTLY, pg_repack, a backfill, an MV swap, anything with `--apply` and a manifest | (a)–(g) below in full under its own claim; the io cap and `box_is_saturated` | a condition the runner waits on |
| **S — scheduled bulk** | weeklies, dailies, the crawls, USASpending — dispatcher rows | the dispatcher's own gates (budget row, phase lock, io cap, cooldown/backoff, group, `prod_session`) | the row's deadline rule |

A class-P prompt carries `when: after cc-<n>` (the prompt whose push it follows) or `any`, and no window /
lapse / hard-stop rows; its STOP table keeps the box rows (`held`, the census,
io) and drops the clock rows. A file with a class-B statement makes the whole
push class B; the prompt names each file's class and the dry run's file list is
the check. The dry run lists EVERY pending file in the workdir — a prompt that
holds a file must say what rides with it (cc-259). A session with two pushes
re-reads the (d′) row and the dry run before each (cc-263). History: the 05:45–09:00 UTC blackout clause was retired by cc-243
(FIX-1124 part 2), the clocked vacuum spacing by cc-247 (FIX-1342).

- **(a) Unguarded owners, derived from the database.** A pg_cron job that does
  not defer to a supervised session is UNGUARDED: it fires inside one. Derive
  the set at prompt time — for VACUUM rows the registry test (`job_registry.job
  = cron.jobname AND deadline_rule !~ '^at ' AND 'prod_session' = ANY (gates)`
  reads `dispatched`), for procedures `Q_CRON_JOB_PIPELINES`'s `guarded` column
  (`packages/data/src/lib/cron-job-pipelines.ts`). Since cc-267 (FIX-1396,
  2026-11-11) every VACUUM row is a dispatched row gated `{prod_session}`; the
  unguarded pg_cron set is the probes (box-health, the three vm-probes), the
  watchdogs, the dispatcher tick, the two retentions and platform-counts-daily
  — read 3 of the last timing prompt prints the set. Start with **no VACUUM
  live** and **no unguarded VACUUM cron whose 14-d mean or last wall > 60 s
  slotted inside `[start, start + 2 × expected wall]`**.
- **(b) Autovacuum headroom, not a dead-tuple absolute.**
  `(trigger − n_dead_tup) / rate > 2 × expected wall` on `entity_connections`,
  `financial_entities` and `financial_relationships`, with `rate` from **two
  readings ≥ 30 min apart**. A rate of zero measured at the 03:00 UTC trough is
  the weakest possible input to a rate gate — re-read it inside the window the
  op will actually run in.
- **(c) Crawl arms.** No crawl unit past its own job's interval in the last
  60 min. `partial` is the crawl arm's DESIGNED terminal status and is
  ALLOWED; what is not allowed is a unit still `running` at start, or a unit
  whose wall exceeded its job's interval.
- **(d) Watchdogs.** Both `*/2` jobs 60/60 in the last 60 min, no
  `job startup timeout` on any job, and no budgeted job left `running`.
- **(d′) The startup-timeout row (FIX-1377, cc-262; narrowed on Craig's
  rulings of 12-09, cc-390).** Every class-P STOP table carries the row **"3
  or more `job startup timeout`s on any job within the last 60 min, a named
  status pair not counted → no push"**. Read it from `cron.job_run_details`.
  - A **named status pair** is one `box-health-probe` row and one
    `dispatcher-tick` row at second 0 of `:01` or `:31`, whose instant falls
    inside a status run by `status_snapshot` (`fetched_at − query_time_ms` →
    `fetched_at`). The report names it with that status row. It adds nothing
    to the count.
  - **Class B carries no row.** `prod_op_gate` (d) holds class B's startup
    timeouts 3 h in code: `c_st_window_b CONSTANT interval := interval '3 hours';`.
  - The row was born of the 11-02 throttle, whose timeouts came in bursts
    with clean 15-min buckets between them, so a 60-min "any timeout" window
    reopened mid-throttle and the dispatcher armed a heavy unit into each gap.
    The census has the numbers: the old row ("any timeout, or a ring sample
    at load1 > 8, in 3 h") held a class-P push 62.1 h over 11-01 → 12-10,
    this one 31.2 h, and the code gate alone left open minutes inside three
    throttles; the load1 clause added none
    → [`docs/audits/2026-12-10-startup-timeout-census.md`](../audits/2026-12-10-startup-timeout-census.md).
- **(e) Interlock.** `prod_session_state()` clear, `live_writers` empty.
- **(f) Front door, in RENDERS (FIX-1232).** Renders lost (57014 statement
  timeouts grouped by second, so one page's 4–6 fanned-out reads count once)
  over the last 60 min fail **only when both** exceed their bounds: more than
  the Poisson-P99 floor at the printed baseline (6 in 60 min at 0.033/min) **and**
  a ratio over **2 ×** that baseline. Front-door 5xx over the last closed
  15-min bucket fails **only when** pct > 1 % **AND** n5xx > the exact binomial
  P99 at **p0 = 0.23 %** (the median day, cc-162 read 3; re-measured ~10-03);
  a bucket of n < 30 proves nothing (FIX-1233). At n = 183 the floor is 2, so
  cc-151's 2/183 = 1.09 % passes and 3/183 fails. Read both with
  `pnpm --filter @civitics/data data:census:cancellations:prod` (Logs API;
  opens no Postgres connection) and quote the renders, the events, the
  baseline, and the edge line's p0 and floor it printed. The baseline is not
  re-derived in renders until ~10-03. **A paced runner's pre-CALL reading
  judges the time OUTSIDE its CALL spans; the CALLs are judged by
  `--renders-per-call-max`; a breather the census still holds at
  `--breather-max-s` is a stop in stop mode** (a would_trip in report mode; a
  breather the walls still hold proceeds) (FIX-1234).
- **(g) Conditions, not a fixed band.** The nightly is the thing a fixed
  22:30–01:00 band was standing in for, and it is READABLE, so read it: no
  `nightly_cron` phase `running` (`data_sync_log`, last phase `complete`), and
  the nightly's next START — the DISPATCH time, **21:00 UTC**, where
  `/api/cron/gha-dispatch/nightly-request` fires it (FIX-1218; `prod_op_gate()`'s
  `c_nightly_start`), not the 22:35–22:50 the GitHub offset used to put it at;
  the `schedule:` fallback still arrives ~1.6–2.7 h later and stands down on
  `already_ran` — **≥ `2 × expected wall + 15 min`** away. From cc-243 the
  START is a dispatched unit (FIX-1336: `by 0 21 * * *` window 120 min, fired by
  `/api/cron/gha-dispatch/nightly-request` on the dispatcher's request stamp; the legacy `0 21` slot is gone, FIX-1350),
  still at ~21:0x UTC. Still ≥ 60 min before any weekend-only job. A class-P
  push waits only on the three phase-state clauses, not on `2 × wall + 15 min`.
  Vacuum spacing is a state (a live VACUUM) or a slot in the span (rule (a)),
  never a clock after an END — retired on the cc-242 census (idle 0/3),
  FIX-1342. Say which window you are in,
  with the clock reading. These conditions — (g), (d), (e), and rule 155
  (re-cut 10-24: mechanised, not clocked) on vacuum spacing — are readable as
  `SELECT public.prod_op_gate(<expected seconds>)`, and a runner waits on them
  with `session:wait-for-gate` (FIX-1215); (f) stays the census.
  >
  > Why: a fixed band is wrong in both directions. cc-141 opened at 23:21 UTC
  > and lost its whole run to a band whose night had already finished — that
  > weekday nightly ran 22:49–23:01. The wall is what varies: a weekday nightly
  > is ~15 min, a Sunday drop night ~100 min. A condition reads the difference;
  > an hour cannot.

> Gate (b) by class: class P needs no (b) reading at all — its wall is inside
> one reading's noise; class B keeps the two readings ≥ 30 min apart. Demanding
> two readings to bound a metadata-only DDL costs an hour to bound a
> millisecond (cc-142 §5). State the op's expected wall; the class follows from
> it.

> A gate must describe a state prod actually visits — `partial` is a terminal
> status; "≤ 5,000 dead" is twelve minutes after a vacuum you are forbidden to
> be near. Write gates from the instrument's own state vocabulary as ratios or
> headroom, never as absolutes only a vacuum can reach.

The measured instance is cc-131's read 7, written up in
`docs/audits/2026-09-18-fix1187-set2-deferred.md` §2: thirteen gates, eleven
passing, and both failures the clock rather than the data.

### Verification

- `pnpm build` (or `turbo run typecheck` + `lint` for a code-only change) before
  any non-`[skip vercel]` commit.
- **`tests.yml` runs FOURTEEN blocking steps** (FIX-1414 added
  `check:workflows`, FIX-1583 `check:held-pages`): `typecheck` · `lint` · `check:reads` ·
  `check:render-timeouts` · `check:held-pages` (after its `:test`) · `check:workflow-parity` · `check:workflows` ·
  `check:proconfig` · `check:no-store-routes` · `check:job-registry` (after its
  `:test`, FIX-1307) · `db-query:test` (FIX-1373) · the three unit suites
  (`@civitics/data`, `@civitics/app-civitics`, `@civitics/db`). Run the ones a
  change can plausibly break before pushing, not after. A
  `.github/workflows/**` change runs `check:workflows`. `check:render-timeouts` also fails a `revalidate` page that reads
  through `withDbTimeout` without calling `assertRenderNotDegraded()`
  (FIX-1227).
- The `scripts/test-*.mjs` suites are fast and dependency-free — run them
  (`fixes:test`, `fix:add:test`, `cc:verify:test`, `board:test`,
  `session:worktree:test`, `drain:test`, `check:proconfig:test`,
  `check:no-store-routes:test`, `check:render-timeouts:test`, `check:held-pages:test`, `check:job-registry:test`,
  `check:doc-links:test`, `session:held:test`, `hook:test`, `fix1258:test`,
  `check:workflows:test`). `check:workflows:test` is the one exception to
  dependency-free: the check it runs imports js-yaml (a root devDependency), and
  its kill proof reads `fa3a54cd` from history. `cc:verify:test`
  also covers `cc:prompt`; `fixes:test` also runs `session:held:test`.
  `board:test` (which also runs the phase-goals pin) and `pnpm check:doc-links`
  run in `fixes-integrity.yml` on every push (FIX-1243), as do
  `session:held:test` and `hook:test` (FIX-1250), and `cc:stop-hook:test`,
  `hook:guard:test`, `cc:runner:test` and `session:worktree:sweep:test` (cc-527),
  and `cc:stub:test` (cc-530).
- **Moving a doc** goes through `pnpm check:doc-links --archive <name>.md
  --dry-run`. The dry run lists every `git mv` and every rewrite; without
  `--dry-run` it performs them. It refuses a doc that code or a migration
  cites by path. Add a line to `docs/archive/README.md`.
- `pnpm fixes:check` after each commit.
- **The clone pass gates its slow proofs (FIX-1501, cc-402).** A push prompt's
  clone suite (`CIVITICS_CLONE_TESTS=1`) needs no other flag:
  `CIVITICS_CLONE_PROOFS` unset is `auto`, which reads the branch and runs each
  gated case only when a changed file is one of its sources, or a changed file
  under `supabase/migrations/`, `supabase/held/` or `scripts/` names one of its
  objects or `pipeline_state` keys outside its comments and its function bodies
  (a `DO` block's body is read; cc-406). A code-only, unattended prompt that runs the clone pass and reads
  `FULL RUN DUE` at its end runs it once more with `CIVITICS_CLONE_PROOFS=all`
  before it lands, if no other `cc-*.running` marker is in the prompts folder,
  and prints its counts; a supervised or prod-writes prompt never does. A clone
  case whose own time is 10 s or more takes the gate: an entry in
  `CLONE_PROOFS` (`packages/data/src/__tests__/lib/proof-gate.ts`) and
  `{ skip: proofGate("<key>") }` on its test line; a session that edits a gated
  case runs it with `CIVITICS_CLONE_PROOFS=<one of its objects>`.
- **A GHA-workflow FIX's receipt is the next run AT ITS SLOT — dispatched or
  scheduled** (rule 71, rewritten by FIX-1218). `nightly.yml`,
  `sync-canary-check.yml`, `platform-snapshot.yml`, `irs990.yml`, `audit.yml`
  and `crs-summaries.yml` are fired by `/api/cron/gha-dispatch/<stem>` (Vercel
  cron) as `workflow_dispatch`; the first three keep `schedule:` runs as
  fallbacks, the last three have none (FIX-1424, cc-292). Read runs with `gh run list --workflow <file>`
  WITHOUT `--event schedule`, which now hides the run that did the work, and
  read the dispatcher's own stamp, `pipeline_state.gha_dispatch_<stem>`. Never
  hand-dispatch a nightly to make a receipt: the slot is the receipt.
- Report what actually happened. A skipped step is reported as skipped.

### Reporting

- Write the report through `/cc`'s path so `pnpm cc:verify <n>` can check it.
- The structured header makes claims checkable. The prose section —
  **what contradicted the design** — is where the value has been. Keep it free.
