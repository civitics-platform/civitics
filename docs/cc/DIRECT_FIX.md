# Direct FIX runs: the contract

You are running a stub: a prompt file with `kind: fix`. It names one FIX and this
file. **The FIX's bullet is the spec.** There is no other prompt. Its `desk:` is the
desk that reviews your report; a FIX in the CC runner's own code carries
`desk: runner`.

1. **Read first, in the live tree, before any edit.** `pnpm fixes:status FIX-N`,
   then the bullet's own line (`grep -n "id:FIX-N-->" docs/FIXES.md`; never that
   file whole), then every file the bullet names.
2. **Stop and report if the bullet is wrong:** the FIX is already closed, its
   premise does not hold, or the fault is in another code path than it names. Do
   not fix the other thing.
3. **One FIX, one set of commits, the usual trailers, the usual report.** The
   commit that lands the fix carries `Fixes: FIX-N` and the `Verified:` value the
   work earned.
4. **Stop and report `needs a prompt`** when the fix needs a migration push, a
   prod write, a decision, a change a visitor reads, or more than about ten files.
5. **Everything else is unchanged:** `/cc`'s contract (`.claude/commands/cc.md`)
   and the standing rules in [PROMPT_TEMPLATE.md](PROMPT_TEMPLATE.md). That is the
   worktree, the push gate, the report and `cc:verify`.

A run that stops under 2 or 4 lands no fix and writes no `Fixes:` line. The FIX
stays open, and `stopped_items` says why.
