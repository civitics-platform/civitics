# /cc-review

Review one desk's landed reports, and write its handoff and its next prompts.

```
/cc-review ops
/cc-review ops --folder <path>     # a prompts folder other than the configured one
```

The CC runner starts this by itself when a desk's reports are due a review.

## Instructions

The arguments are: $ARGUMENTS

**The first git command of a review is `git --no-optional-locks status --short`.** A
bare `git status` is denied.

1. The first word is the desk: one of `desks` in `docs/cc/cc.config.json`, or `none`
   for prompts that name no desk. Anything else, or nothing: say what you were given
   and stop.
2. The prompts folder is the path after `--folder`. With no `--folder` it is the
   configured one:

   ```bash
   node -e "import('./scripts/lib/cc-config.mjs').then(m=>console.log(m.loadCcConfig().promptsDir))"
   ```

3. Read [docs/cc/REVIEW.md](../../docs/cc/REVIEW.md), whole, and follow it in its order.
   It is the contract: what to read, what to write and where, and what a review never
   does.

Stay in the directory you started in. Make no worktree.
