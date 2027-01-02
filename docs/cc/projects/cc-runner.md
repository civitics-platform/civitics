---
slug: cc-runner
title: The CC runner — ready work starts itself, every run stays visible, a review fires when a desk drains
lanes: [hygiene]
status: active
plan: design-cc-runner-2026-12-29
goal: "P1 · Infrastructure"
steps:
  - {id: s1, kind: cc, ref: "cc-525", title: "the probe — what a background session, agent view, a settings profile and a denied command do on this machine; this plan file lands; the prompt reader takes kind, fix, step and desk", done: 2026-12-30}
  - {id: s2, kind: cc, ref: "cc-526", title: "the boundary — the Stop hook, the guard hook, the profile, a launcher, the check", done: 2026-12-30}
  - {id: s2a, kind: cc, ref: "cc-529", title: "the boundary closed — every tool that runs a command, no MCP tool, no tool that starts a session, gh by allowlist; leftover worktrees swept (cc-527); a subagent's command, claude and cc:runner from inside a run, a guard that fails (cc-529)", done: 2026-12-31}
  - {id: s2b, kind: cc, ref: "cc-528", title: "the queue — decide, watch, status, pause, resume, hold, release, stop, launch <n>; prompts only", done: 2026-12-31}
  - {id: s3, kind: cc, ref: "cc-530", title: "direct FIX runs — cc:stub, the contract, /cc reads kind; the build files two small FIXes for it", done: 2027-01-01}
  - {id: s4, kind: cc, ref: "cc-533", title: "at landing — verify, the open-count delta, CI by gh; the board's runner strip; awaiting review and reviewed", done: 2027-01-01}
  - {id: s5, kind: op, ref: "", title: "the dry ticks in the real folder agree with Cowork's count (cc-528, cc-530); Craig is holding the lanes, so there are no hand starts to set a dry day beside", done: 2027-01-01}
  - {id: s6, kind: op, ref: "", title: "live at one in flight on the two stubs, cc-531 then cc-532; then the held lanes' prompts"}
  - {id: s7, kind: op, ref: "", title: "the review task exists (Civitics review desk); a Cowork task takes no API trigger, so Craig starts it with Run now or by telling a desk; its first run reviewed cc-532", done: 2027-01-01}
  - {id: s8, kind: cc, ref: "cc-534", title: "the runner says when a review is due, per desk: drained, a runner stop or a verify FAIL, or four hours; it fires nothing (Craig, 01-01); an hourly schedule only if that proves a bottleneck", done: 2027-01-01}
  - {id: s8a, kind: cc, ref: "cc-535", title: "the local reviewer — the contract, the command, the review guard, the runner's start, the limits, the strip", done: 2027-01-01}
  - {id: s8b, kind: op, ref: "", title: "the first review the runner starts, on a lane's batch"}
  - {id: s8c, kind: cc, ref: "cc-551", title: "after the first night: a desk's reviews two hours apart, every ready prompt in one review, a design before a delete on prod, stamped times", done: 2027-01-02}
  - {id: s9, kind: receipt, ref: "FIX-1591", title: "a week of runner starts — no command past the guard, no session left in needs-input, every report verified"}
  - {id: s10, kind: cc, ref: "", title: "plan-step runs — kind step, the step's fields in a plan file, at most three unreviewed"}
  - {id: s11, kind: op, ref: "", title: "the first design built by plan steps"}
---

# The CC runner

Craig starts every `/cc <n>`, tells each Cowork desk when to review, and
answers every rec. Of prompts cc-470 to cc-524, 44 of 55 say `unattended-ok`
(36 code-only, 8 prod-reads); the other 11 are supervised `prod-writes`. The
runner takes the first two jobs off him for those 44 and leaves the 11 alone.

**The runner is a script, not an agent.** Readiness is `cc:prompt`'s
`when_status`; everything else it reads is front matter and files in the
prompts folder. It writes nothing in the repo and opens no database connection
of its own. Its only git writes are in the primary checkout: a fetch while a run
it started is in flight, and at a landing the `pull --ff-only` and the worktree
sweep (cc-533).

**One work-item shape.** A work item is a prompt file with a cc number. A
`kind: fix` or `kind: step` item is a stub whose spec is a FIX bullet or a plan
step, written by `cc:stub`. The stub is the tag: agents never pick from the
open list.

**The unattended boundary is structural.** A settings profile used only for
runner launches turns the `ask` rules into `deny`, starts no MCP server, and
registers a PreToolUse hook on every tool. The hook denies prod pushes, the
service-role path, an untimed prod read, workflow starts but `tests.yml`, tools
that start a session, and `claude` or `cc:runner` used to start or steer one. It
reads a subagent's commands too, and a hook that fails blocks the call. Nothing
answers a permission prompt.

**s2a is done** ([the record](../../audits/2026-12-31-cc-runner-boundary-last-holes.md),
after [cc-527's](../../audits/2026-12-31-cc-runner-boundary-closed.md)). Nothing starts
all the same until Craig sets `minCc` and makes the switch file (s6). `BOUNDARY_CLOSED`
in `scripts/lib/cc-queue.mjs` turns every start off again from the code.

**Every run is visible.** Each is a named background session; the runner's
status table and the board's strip are built from the same marker files.
Pause stops new starts. Stop writes a `.stopped` file, and a stopped item is
never restarted by the runner. How to use it: `docs/OPERATIONS.md` §The CC runner.

**A landing is the runner's own work** (cc-533). It pulls the primary, reads
`cc:verify`, the open count and CI, sweeps the worktree, writes `cc-<n>.landed`
and renders the board. That file is what a review starts from.

**A review is due in batches** (Craig, 2026-12-29): when a desk's queue drains,
at once when the runner stops a run or a report fails verify, and when the
oldest unreviewed report passes four hours. The runner says so, per desk (cc-534).
The script's own checks still run at every landing. No scheduler is built.

**A review is a local Claude Code session the runner starts** (Craig, 2027-01-01;
cc-535), for the desks in `reviewDesks`. Its contract is
[REVIEW.md](../REVIEW.md). It reads the repo and the prompts folder, writes only in
the prompts folder, and reads no prod. The guard has a mode for it.
`REVIEW_BOUNDARY_CLOSED` in `scripts/lib/cc-reviews.mjs` turns every review start off
again from the code. A day holds at most 12 runs and 6 reviews, unless the config
says otherwise.

**After the first night** (Craig, 2027-01-02; cc-551). Six reviews of one desk for eight
runs: each wrote the next prompt or two, and the last landing of those drained the desk
again. So a desk that has only drained is reviewed at most once in two hours, and a review
writes every prompt that is ready. Work that ends by deleting or rewriting stored rows on
prod stops at its design until Craig answers.
A time is stamped by `cc:prompt --stamp`, and a prompt that is not stamped does not start.
One file of what waits on Craig, `desk/for-craig.md`, is ruled and not in the contract
yet: the review guard does not let a review write it.

This is not the paced-ops runner, which paces one prod operation.

Steps s2 to s4 are started by hand, since the runner does not exist until they
land. Each `ref` is filled when its prompt is written. The design doc holds the
rules, the measured figures and what s1 has to settle before s2 is written.
