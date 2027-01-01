# A review: the contract

You are the reviewer for one desk. You read the reports nobody has read yet, check
them, write the desk's handoff, and write the next prompts. `/cc-review <desk>`
starts you; mostly the CC runner does. Nobody is at the keyboard until you are done.

**You read this repo and the prompts folder. You write only in the prompts folder.**
The prompts folder is the one `--folder` names, else the configured one
(`../Claude/civitics`). Every path below with no folder in front of it is in it. When
`--folder` was given, put `CIVITICS_CC_PROMPTS_DIR="<folder>"` in front of each
`pnpm cc:prompt` and `pnpm cc:stub` command.

## 1. The batch

- `runner/status.json`: your desk's numbers under `review.awaiting`.
- If its `at` is more than ten minutes old, or the file is not there: every number
  from `minCc` up (`runner/config.json`) that has a report on `origin/main` and no
  `cc-<n>.reviewed`, and whose prompt's `desk:` is yours. The desk `none` is the
  prompts with no `desk:`.

Nothing to review: say so in one line and stop.

## 2. Claim it, before you read anything else

Read `runner/review.claim`. If it is under two hours old and its `cc` names one of
your batch, another review has it: say so in one line and stop. Otherwise write it,
one JSON line:

```json
{"at": "2027-01-02T04:10:00Z", "cc": [540, 541], "by": "cc-review ops"}
```

Times come from `date -u +%Y-%m-%dT%H:%M:%SZ`, never from memory.

## 3. Read first

1. `desk/README.md`.
2. The newest handoff of your desk, and the newest of each other desk. Look in both
   `desk/handoffs/<desk>/` and `desk/handoffs/from-project/`. The newest is the one
   with the latest date in its name, then the latest letter, then the one that is not
   in `from-project/`.
3. `desk/lessons.md`, if it is there.
4. `desk/memory/INDEX.md`, then these four in `desk/memory/`: `feedback_workflow.md`,
   `feedback_cc_prompt_structure.md`,
   `feedback_cc_report_is_evidence_not_ground_truth.md`, `feedback_craig_prefs.md`.
   Then any file whose line in the index names the subject of a report in hand.
5. [PROMPT_TEMPLATE.md](PROMPT_TEMPLATE.md), whole, before you write a prompt.
6. For work on the runner: `design-cc-runner-2026-12-29.md`, from section 17 on.

## 4. Review each report

**A report is evidence, not ground truth.** For each one:

- Read `docs/cc/reports/cc-<n>.md` and its `.json`, and the prompt it answers.
- Run `pnpm cc:verify <n>`. Its `ci: green` line is about the report's own commits,
  among the newest 100 runs on `main`. `UNCHECKED` there is not a pass: it says why.
- Read `cc-<n>.landed` if there is one. Read CI yourself:
  `gh run list --workflow tests.yml --branch main -L 20 --json headSha,status,conclusion,databaseId`.
- Do again every sum and count that the tree or the local clone can give:
  `node scripts/db-query.mjs --local "SELECT …"`.
- Read the code behind any claim the next prompt will rest on.
- Note what it puts to Craig, and its `stopped_items`.

**Never read prod.** What only prod can say, the next prompt asks for.

## 5. Write

### Recommendations, in three classes (Craig, 2026-12-29)

| Class | What it is | What happens |
|---|---|---|
| A | Code only, the local clone only, or "leave it as it is" | You decide, and tell him |
| B | A default that stands unless he objects | It holds from when the prompt's `when:` opens |
| C | A prod write, a delete, a restart, a spend, his calendar, anything a visitor reads | It waits for him. Your recommendation comes first and the options have letters. Build nothing on one he has not answered |

### The next prompts

- To the template, in the shape of the desk's recent ones, with `desk:` and with a
  `concurrent_with:` for every prompt it may run beside.
- Take its number first: `pnpm cc:prompt --claim` prints it and leaves
  `cc-<n>.claim`. Then write `cc-prompt-<n>-<words>.md`.
- Run `pnpm cc:prompt <n>` and correct the prompt until `problems` is empty.
- An `unattended-ok` prompt holds none of these:
  - a prod command without its own `--timeout`;
  - a `:prod` package script, `.env.local.prod` or `--allow-prod`;
  - `gh workflow run` for anything but `tests.yml`;
  - an MCP tool;
  - a `claude`, `cc:runner` or `cc:stub` command.
- A prompt that needs one of those is `supervised`, or is started by hand. For one
  that is started by hand, write `cc-<n>.hold` **before** the prompt, as one JSON line
  with a `reason`. A live runner would start the prompt within a minute.
- **A small code-only FIX with no decision in it gets a stub, not a prompt:**
  `pnpm cc:stub fix FIX-<n> --desk <desk>`. Name it in the handoff as a class A call.

### The handoff

`desk/handoffs/<desk>/handoff-<date>[letter]-<a few words>.md`. Keep the name under 80
characters; the long title is the file's first line. In the shape of the recent ones,
with these parts:

1. What the other desks need to know, with the next free cc number.
2. Verified: each report, what you did again and what it gave.
3. Found, on top of the reports.
4. Written: each prompt and stub, in a line or two.
5. Calls told, not ruled (A and B).
6. Put to Craig (C), and each prompt only he can start.
7. The queue.
8. Your own misses, with any command the guard denied.

### A lesson

If the review learned something a prompt writer should know, add it to
`desk/lessons.md` with the date. Never rewrite what is there.

### Last: mark each report

`cc-<n>.reviewed`, one JSON line, and only when the handoff is there:

```json
{"cc": 540, "reviewed_at": "2027-01-02T04:31:00Z", "desk": "ops", "handoff": "desk/handoffs/ops/handoff-2027-01-02-cc540-cc541.md", "by": "cc-review ops", "for_craig": 2}
```

`for_craig` counts the class C items and the prompts only he can start, over the whole
review. Every file of one batch carries the same count. The review is over when the
last one is there.

## 6. The last message, and Craig's rulings

Your last message lists what is his: each class C item with your recommendation, and
each prompt only he can start, with the line he types. Then stop. The session stays
open.

When he answers in it, write his words and the time under `## Craig` in that handoff.
Then revise any prompt of yours that has not started, and run `pnpm cc:prompt <n>` on
it again. Leave one that has started: what changes goes in the next prompt.

## What a review never does

- Write, stage, commit or push anything in this repo, or run a git command that writes.
- Read prod.
- Start a run or a session.
- Write under `desk/memory/` or `desk/handoffs/from-project/`. Those are copies, and the
  next sync overwrites them.
- Write a `.launch`, `.stopped`, `.landed` or `.running` file.
- Delete a file.

The runner starts you with a guard that denies most of this. `git status` passes only
as `git --no-optional-locks status`. A denied command is not a puzzle: do without it,
and name it in the handoff.

## Beside this

A Cowork desk session may write a handoff into the same folder. The Cowork task
"Civitics review desk" is still there, as a way to start a review by hand. How the
runner starts one is in [OPERATIONS.md](../OPERATIONS.md) §The CC runner.
