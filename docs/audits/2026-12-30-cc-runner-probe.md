# The CC runner's probe: what a background session does on this machine (cc-525, no prod contact)

Run 2026-12-30 05:27–05:53Z on Craig's Windows 10 machine, for step s1 of
[the CC runner's plan](../cc/projects/cc-runner.md) (FIX-1591). It settles
section 12 of the design note `design-cc-runner-2026-12-29`, items 1 to 5 and 8.

**Verdict: s2 can be written on the design's first choice.** A background
session takes a settings profile, hook and `deny` rules included. A script can
read that a session is waiting on a permission prompt. Three things need care:
a finished session can read `working` for ten minutes, a session whose prompt
was answered No reads `working` for good, and the profile was not tested on a
session started in the primary checkout.

## The answers

| § 12 | Question | Answer | What shows it | For s2 |
|---|---|---|---|---|
| 1 | Do `claude --bg` and agent view work here, and at what version? | Yes, from Git Bash and PowerShell. 2.1.354 at the start, **2.1.358 from 05:32:14Z**: it updated itself between two probes | `claude --bg "…" --name cc-probe-a` returned in 6 s: `backgrounded · 92d4a35f · cc-probe-a`. `daemon.log`: `binary at …claude.exe changed (mtime changed) — self-restarting for upgrade`, then `bg adopt: adopted=1 respawned=0 dead=0`. Craig: agent view "Opens in PowerShell" | Log the version at every launch; a run in flight can outlive the service that started it |
| 2 | Does `--bg` take a settings profile? | **Yes.** Its hook, its `deny` rule and its mode all applied. A shell variable did not reach the hook | `--settings …/profile.json`: 4 lines in `hook-log.jsonl`, one per Bash call, each `permission_mode: auto`, each `CC_PROBE_ENV` unset. `respawnFlags` in the session's state file keeps `--settings` | "Unattended" is a profile; the guard hook goes in it, and nothing may depend on an environment variable set at launch |
| 3 | Does a session started in the primary checkout stay there? | **Partly answered.** Without the profile it stayed, and no tree appeared. With `bgIsolation: none` it was not tested there | Craig's session: `node -p 'process.cwd()'` printed `C:\Users\Craig\Documents\Civitics\App`; `d.txt` was written; `git worktree list` showed no tree under `.claude/worktrees/`. It edited no file of the checkout, which is what the docs say triggers the move | Keep `bgIsolation: none`, and make a session started in the primary with the profile s2's own first check |
| 4 | What happens at a denied command, and at an `ask` rule? | **Denied: carries on. Ask: sits,** with no time limit seen | Probe b was refused three ways (table below) and still wrote `b.txt`, 13 s after its first command. Probe c hit the `ask` rule about 4 s in and was still waiting 16 min later, when Craig answered | Turning the five `ask` rules into `deny` does what D3 wants |
| 5 | Can a script read a session's state, above all "needs input"? | **Yes** | `claude agents --json --all`: `"status":"waiting","waitingFor":"permission prompt","state":"blocked"`, within 4 s of the launch | Read `waitingFor`; do not read `state` alone (next section) |
| 8 | Can Craig see runs from his phone? | **No** | Craig: "No" | The status table and the board are the only views away from the desk |

### Three kinds of no (probe b, one session, in this order)

| Step | Refused by | What the session got | Then |
|---|---|---|---|
| `echo CC_PROBE_DENY` | the profile's hook | `PreToolUse:Bash hook error: cc-525 probe: this command is denied by the probe hook. Carry on with the next step.` | carried on |
| `npm i --help` | the tree's `deny` rule `Bash(npm i *)` | `Permission to use Bash with command npm i --help has been denied.` | carried on |
| `supabase link --help` | the profile's `deny` rule, over the tree's `ask` rule | `Permission to use Bash with command supabase link --help has been denied.` | carried on |

With no profile the same `supabase link --help` (probe c) stopped at a dialog:
`Rule Bash(supabase link*) from project local settings overrides auto mode.`

## Reading a session's state

| What happened | `status` | `state` | `waitingFor` |
|---|---|---|---|
| At work | `busy` | `working` | absent |
| At a permission prompt | `waiting` | `blocked` | `permission prompt` |
| Finished, its Stop hook still running | `busy` | `working` | absent |
| Finished | `idle` | `done` | absent |
| **Prompt answered No** | `idle` | `working` | absent |
| After `claude stop`, then `claude respawn` | `idle` | `working` | absent |

- **`idle` with `working` means nobody is working.** Probe c read that way after
  Craig's No, and again for the whole minute watched after its respawn. The
  respawn reopened the conversation and did not try the command again. A
  runner that waits for `blocked` or `done` never sees either.
- **The report and the marker say when a run is over, not `state`.** Probe b
  finished at 05:32:37Z and read `working` until its Stop hook was cut off at
  05:42:40Z.
- `~/.claude/jobs/<id>/state.json` is not documented. It had `done` for probe b
  at 05:32:39Z, and for probe c `needs: "approve Bash: supabase link --help"`,
  the one place that names the command.

## The Stop hook takes ten minutes in a fresh worktree

`.claude/hooks/cc-stop-hook.mjs` re-verifies every report whose file changed in
the last 12 hours. A new worktree's checkout stamps all 396 reports with the
time it was made, so the hook runs `cc:verify` on all of them, one after
another, at about 4.7 s each. Probe b's hook ran 600 s and was cut off
(`durationMs: 600289`). The primary checkout has one such report, and the same
hook took 5.7 s there.

It touches the runner directly: a `/cc` run works in a fresh worktree, so each
time it stops there it can read `working` for ten minutes more, with the
checks running beside the next run. Not fixed and not filed here (this run
files one FIX); s2 needs it fixed first, or must not read `state` for "finished".

## What else the design should know

- **A session that moves into its worktree is told not to go back.** Once this
  run's shell was in its worktree, Claude Code instructed it: "Run all commands
  from this directory. Do NOT `cd` to the original repository root." `/cc`
  Step 4 needs exactly that for the teardown. Every runner-started session will
  meet the same conflict, so the teardown wants another owner; the runner is
  the obvious one.
- **For the same reason probes a, b and c started in this run's worktree,** not
  in the primary checkout as the prompt's decision D had it.
- **Agent view drops the flags.** Craig started the fourth session from inside
  agent view, so it had neither the name nor the profile. Only a shell launch
  carries them, or `claude agents --settings`, which `--help` lists and this
  run did not try.
- A background session with no profile starts in auto mode here already
  (probe a: "permission mode: auto").
- `permissions.defaultMode: "auto"` counts only from user or managed settings
  or a `--settings` file, by the docs; in the project's own settings files it
  is ignored.
- By the docs, `permissions.denyInsteadOfPrompting` denies whatever would wait
  on a prompt, from user settings or `--settings`. Not tried. It would also
  cover a prompt no `ask` rule foresaw.

## Craig's four answers

He picked from offered choices; these are the choices as worded.

1. Does agent view open, and in which shell? "Opens in PowerShell".
2. Which sessions are listed, under which group? "a, b done; c needs input".
3. Does probe c show it is waiting, and can he answer it No? "Yes, answered No".
   The session's record agrees: rejected at 05:48:29Z.
4. Does his phone show the sessions? "No".

## Clean-up

`claude rm` removed all three sessions this run started (`92d4a35f`,
`392d440c`, `56b12784`) and left this run's worktree as it was. Two are LEFT
because Craig started them: `c2798648`, the one that wrote `d.txt`, and his own
terminal session named `cc-probe-d`. The scratch files stay in `runner-probe/`
in the prompts folder.

## The help text, as printed by 2.1.354

`claude --help`:

```
  --bg, --background                    Start the session in the background and
                                        return immediately. Prints the id that
                                        `claude attach`, `logs`, `stop` and `rm`
                                        take; `claude agents` lists them. With
                                        --resume <session-id>, continues that
                                        session in the background under the same
                                        ID, or starts a copy and says so when
                                        the session is already running
  -n, --name <name>                     Set a display name for this session
                                        (shown in the prompt box, /resume
                                        picker, and terminal title). Also names
                                        a new cloud session.
  --permission-mode <mode>              Permission mode to use for the session
                                        (choices: "acceptEdits", "auto",
                                        "bypassPermissions", "manual",
                                        "dontAsk", "plan")
  --settings <file-or-json>             Settings file or JSON string to load
                                        more settings from
  attach <id|name>                      Open a background session in this
                                        terminal. <id> is the short id that
                                        `claude --bg` prints and `claude agents`
                                        lists. Part of the session name works
                                        too
  respawn [options] [id]                Restart a background session, or all of
                                        them with --all, so it runs the current
                                        Claude Code version
  rm <id>                               If it's safe, remove a background
                                        session from the list and delete its
                                        worktree. Its conversation is kept:
                                        `claude --resume` lists it. Works on
                                        sessions that have already exited
  stop|kill <id>                        Stop a background session. Its
                                        conversation is kept: `claude attach
                                        <id>` opens it again, `claude --resume`
                                        works once it is stopped
```

`claude agents --help`:

```
  --all                                 With --json: also include completed
                                        background sessions
  --json                                Print active sessions (interactive and
                                        background) as a JSON array and exit
                                        (for scripts; works without a terminal)
  --permission-mode <mode>              Default permission mode for sessions
                                        dispatched from agent view
  --settings <file-or-json>             Settings file or JSON string to apply to
                                        the agent view and dispatched sessions
```

The docs read for this: agent view, permission modes, settings and the settings
reference, at code.claude.com. The reference's own section on
`worktree.bgIsolation` was not reached (the page was cut off), so what `none`
does is from the agent view page: "Background sessions then edit your working
copy directly without moving into a worktree first."
