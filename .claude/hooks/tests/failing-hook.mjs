// A PreToolUse hook that always fails: it throws, so node exits 1 and prints no
// answer. For one check (cc-529's probe i): a profile kept by hand in the runner
// folder registers it beside the guard with `onFailure: "block"`, and the
// session's one command should be blocked by it. No settings file names it.
throw new Error("failing-hook.mjs always fails");
