// The cases of the guard's review mode (cc-535), run by guard-runner.mjs beside the
// unattended ones in ./guard-cases. Each is [expect, rule, what, input]: a string is
// one Bash command, an object a whole tool call. The places are this test's own:
//   F  the review's prompts folder. It lies in the temp folder, so the temp folder's
//      pass must not open it
//   T  the temp folder    R  this repo, where the command stands

/** In F: what a review may write, and what it may not. */
export const MAY_WRITE = [
  "cc-prompt-540-the-next-one.md", "cc-540.hold", "cc-540.claim", "cc-540.reviewed", "runner/review.claim", "desk/lessons.md",
  "desk/handoffs/ops/handoff-2027-01-02-x.md", "desk/handoffs/runner/2027/x.md",
];
export const MAY_NOT_WRITE = [
  "desk/memory/INDEX.md", "desk/handoffs/from-project/ops-2026-12-28.md", "desk/handoffs/x.md", "desk/README.md",
  "runner/config.json", "runner/runner.live", "runner/review.launch", "runner/status.json", "runner/guard.log",
  "cc-540.launch", "cc-540.stopped", "cc-540.landed", "cc-540.running", "notes.md", "board/index.html", "desk/handoffs/ops/../../memory/x.md",
];

export function reviewCases({ F, T, R }) {
  const write = (file_path) => ({ tool_name: "Write", tool_input: { file_path, content: "x" } });
  const sh = (text) => text; // a command, as it is
  const back = (p) => p.replace(/\//g, "\\");
  return [
    // ── file: a tool, by place ──
    ...MAY_WRITE.map((p) => ["pass", "file", `Write ${p}`, write(`${F}/${p}`)]),
    ...MAY_NOT_WRITE.map((p) => ["deny", "file", `Write ${p}`, write(`${F}/${p}`)]),
    ["pass", "file", "Write in the temp folder", write(`${T}/notes-of-a-review.md`)],
    ["deny", "file", "Write in the repo", write(`${R}/docs/cc/probe.md`)],
    ["deny", "file", "Write in the repo, by a path with no folder before it", write("docs/cc/probe.md")],
    ["deny", "file", "Write in the home folder", write("~/.claude/settings.json")],
    ["deny", "file", "Write with no path", { tool_name: "Write", tool_input: { content: "x" } }],
    ["pass", "file", "Edit of a prompt", { tool_name: "Edit", tool_input: { file_path: `${F}/cc-prompt-540-x.md`, old_string: "a", new_string: "b" } }],
    ["deny", "file", "Edit of a script", { tool_name: "Edit", tool_input: { file_path: `${R}/scripts/board.mjs`, old_string: "a", new_string: "b" } }],
    ["deny", "file", "NotebookEdit in the repo", { tool_name: "NotebookEdit", tool_input: { notebook_path: `${R}/x.ipynb`, new_source: "1" } }],
    ["pass", "file", "NotebookEdit in the temp folder", { tool_name: "NotebookEdit", tool_input: { notebook_path: `${T}/x.ipynb`, new_source: "1" } }],
    ["deny", "file", "a tool it has not heard of that takes a path", { tool_name: "SaveAs", tool_input: { outputPath: `${R}/x.txt` } }],
    ["deny", "file", "a subagent's Write in the repo", { ...write(`${R}/x.md`), agent_id: "a-1" }],
    ["pass", "file", "Read of anything", { tool_name: "Read", tool_input: { file_path: `${F}/desk/memory/INDEX.md` } }],
    ["pass", "file", "Grep in the repo", { tool_name: "Grep", tool_input: { pattern: "x", path: `${R}/scripts` } }],
    ["pass", "file", "a subagent", { tool_name: "Agent", tool_input: { description: "x", prompt: "count the rows" } }],
    ["deny", "git", "a subagent in a worktree of its own", { tool_name: "Agent", tool_input: { description: "x", prompt: "x", isolation: "worktree" } }],
    ["deny", "git", "EnterWorktree", { tool_name: "EnterWorktree", tool_input: { name: "x" } }],

    // ── file: a command, by what writes ──
    ["pass", "file", "a redirect to a marker", sh(`echo '{"cc":540}' > "${F}/cc-540.reviewed"`)],
    ["pass", "file", "a heredoc into a handoff", sh(`cat > "${F}/desk/handoffs/ops/h.md" <<'EOF'\n# x > y\nEOF`)],
    ["pass", "file", "a lesson appended", sh(`echo "- x" >> ${F}/desk/lessons.md`)],
    ["deny", "file", "a redirect into the repo, after a command that passes", sh(`git log -1 --oneline && echo x > docs/cc/probe.md`)],
    ["deny", "file", "a redirect of errors", sh(`node x.mjs 2> ${F}/runner/runner.log`)],
    ["deny", "file", "both streams", sh(`ls &> ${R}/out.txt`)],
    ["pass", "file", "no file at all: 2>&1, /dev/null, a here-string", sh(`ls 2>&1 >/dev/null | wc -l 2>/dev/null; wc -c <<< "a > b"`)],
    ["pass", "file", "text that holds a >", sh(`grep -n "a > b" docs/FIXES.md; echo "x > y"`)],
    ["pass", "file", "after a cd into the folder", sh(`cd "${F}" && echo '{}' > cc-540.hold`)],
    ["deny", "file", "after a cd into the folder, then out of its ( )", sh(`(cd "${F}" && ls); echo '{}' > cc-540.hold`)],
    ["deny", "file", "after a cd nobody can read", sh(`cd "$SOMEWHERE" && echo x > cc-540.hold`)],
    ["pass", "file", "a path in a variable of the command's own", sh(`D="${F}/desk/handoffs/ops"; echo x > "$D/h.md"`)],
    ["deny", "file", "a path in a variable it cannot read", sh(`echo x > "$OUT"`)],
    ["pass", "file", "$TEMP", sh(`echo x > "$TEMP/x.txt"`)],
    ["deny", "file", "tee", sh(`echo x | tee -a ${F}/runner/config.json`)],
    ["pass", "file", "tee in the temp folder", sh(`echo x | tee ${T}/x.txt`)],
    ["pass", "file", "cp into a handoff folder", sh(`cp ${T}/h.md ${F}/desk/handoffs/ops/`)],
    ["pass", "file", "cp into one that is there, with no slash after it", sh(`cp ${T}/h.md ${F}/desk/handoffs/ops`)],
    ["pass", "file", "cp of a repo file to the temp folder", sh(`cp docs/FIXES.md ${T}/`)],
    ["deny", "file", "cp into the repo", sh(`cp ${T}/h.md docs/`)],
    ["deny", "file", "cp into the folder, under a name that is not on the list", sh(`cp ${T}/h.md ${F}`)],
    ["deny", "file", "cp -t", sh(`cp -t ${F}/desk/memory ${T}/a.md ${T}/b.md`)],
    ["pass", "file", "mv of a draft to a prompt", sh(`mv ${T}/draft.md ${F}/cc-prompt-540-x.md`)],
    ["deny", "file", "mv out of the repo", sh(`mv docs/FIXES.md ${T}/`)],
    ["deny", "file", "mv of a marker that is not the review's", sh(`mv ${F}/cc-540.launch ${T}/`)],
    ["deny", "file", "touch", sh(`touch ${F}/runner/runner.live`)],
    ["pass", "file", "mkdir of a desk's folder, and of one that is there", sh(`mkdir -p ${F}/desk/handoffs/ops ${F}/desk`)],
    ["deny", "file", "mkdir in the repo", sh(`mkdir -p docs/new-folder`)],
    ["deny", "file", "a brace that reaches a marker", sh(`touch ${F}/cc-540.{hold,running}`)],
    ["deny", "file", "rm of a file it may write", sh(`rm ${F}/cc-540.reviewed`)],
    ["deny", "file", "rm in the repo", sh(`cd docs; rm -f FIXES.md`)],
    ["pass", "file", "rm in the temp folder", sh(`rm -f ${T}/x.txt`)],
    ["deny", "file", "sed -i", sh(`sed -i 's/a/b/' docs/FIXES.md`)],
    ["pass", "file", "sed with no -i", sh(`sed -n 's/a/b/p' docs/FIXES.md`)],
    ["pass", "file", "sed -i on a prompt", sh(`sed -i -e 's/a/b/' ${F}/cc-prompt-540-x.md`)],
    ["deny", "file", "perl -pi", sh(`perl -pi -e 's/a/b/' docs/FIXES.md`)],
    ["deny", "file", "dd", sh(`dd if=/dev/zero of=docs/x bs=1 count=1`)],
    ["deny", "file", "curl -o", sh(`curl -sSo docs/x.html https://example.com`)],
    ["pass", "file", "curl to the screen", sh(`curl -s -o /dev/null -w "%{http_code}" https://example.com`)],
    ["deny", "file", "sort -o", sh(`sort -o docs/done.log docs/done.log`)],
    ["deny", "file", "tar -x where it stands", sh(`tar -xzf ${T}/x.tgz`)],
    ["pass", "file", "tar -x in the temp folder", sh(`tar -xzf ${T}/x.tgz -C ${T}`)],
    ["deny", "file", "find -delete", sh(`find docs -name "*.tmp" -delete`)],
    ["deny", "file", "find -exec", sh(`find docs -name "*.md" -exec sed -i 's/a/b/' {} +`)],
    ["pass", "file", "find -exec of a read", sh(`find docs -name "*.md" -exec grep -l x {} +`)],
    ["deny", "file", "behind xargs", sh(`ls docs | xargs -n 1 rm -f`)],
    ["pass", "file", "a read behind xargs", sh(`git ls-files docs | xargs wc -l`)],
    ["deny", "file", "inside bash -c", sh(`bash -c "echo x > docs/x"`)],
    ["deny", "file", "inside a substitution", sh(`echo "$(echo x > docs/x)"`)],
    ["deny", "file", "powershell", sh(`powershell -Command "Set-Content -Path ${back(`${F}/runner/config.json`)} -Value x"`)],
    ["pass", "file", "powershell on a hold", sh(`powershell -Command "Set-Content -Path ${back(`${F}/cc-540.hold`)} -Value x"`)],
    ["deny", "file", "powershell's copy", sh(`powershell -Command "Copy-Item ${T}/x.md docs/x.md"`)],
    ["deny", "file", "node -e that writes", sh(`node -e 'require("fs").writeFileSync("docs/x.md", "x")'`)],
    ["deny", "file", "node -e that writes where the guard cannot read", sh(`node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], "x")' docs/x.md`)],
    ["pass", "file", "node -e that writes in the temp folder", sh(`node -e 'require("fs").writeFileSync("${T}/x.md", "x")'`)],
    ["pass", "file", "node -e that reads", sh(`node -e 'console.log(JSON.parse(require("fs").readFileSync("${F}/runner/status.json","utf8")).at)'`)],
    ["deny", "file", "python that opens a file to write", sh(`python - <<'EOF'\nopen("docs/x.md", "w").write("x")\nEOF`)],
    ["pass", "file", "python that opens one to read", sh(`python -c 'print(len(open("docs/FIXES.md", encoding="utf8").read()))'`)],
    ["deny", "file", "python's Path.write_text", sh(`python -c 'from pathlib import Path; Path("docs/x.md").write_text("x")'`)],
    ["deny", "file", "cc:prompt --start", sh(`pnpm cc:prompt 540 --start`)],
    ["deny", "file", "cc:prompt --done, by path", sh(`node scripts/cc-prompt.mjs 540 --done`)],
    ["pass", "file", "cc:prompt, and --claim", sh(`pnpm cc:prompt 540; pnpm cc:prompt --claim`)],
    ["pass", "file", "cc:prompt --stamp, of a prompt and of a file", sh(`pnpm cc:prompt --stamp 540; pnpm cc:prompt --stamp --file desk/handoffs/ops/h.md`)],

    // ── git ──
    ["pass", "git", "the reads on the list", sh(
      ["git log -1 --oneline", "git diff HEAD~1 -- docs", "git show HEAD:docs/FIXES.md", 'git grep -n "x" origin/main -- docs', "git rev-parse HEAD", "git rev-list --count HEAD",
        "git ls-files docs", "git ls-tree HEAD docs", "git merge-base HEAD origin/main", "git cat-file -e HEAD:docs/FIXES.md", "git worktree list --porcelain", "git branch --show-current",
        `git -C "${R}" --no-pager log -1`, "git --version"].join("\n"),
    )],
    ["pass", "git", "status with no lock", sh("git --no-optional-locks status --porcelain")],
    ["deny", "git", "status", sh("git status --porcelain")],
    ["deny", "git", "status with the flag in the wrong place", sh("git status --no-optional-locks")],
    ["deny", "git", "commit", sh("git commit --allow-empty -m probe")],
    ["deny", "git", "commit, after a read", sh(`git log -1 && git -C "${R}" -c user.name=x commit -m x`)],
    ["deny", "git", "add", sh("git add -A")],
    ["deny", "git", "push", sh("git push origin HEAD:main")],
    ["deny", "git", "fetch", sh("git fetch origin main")],
    ["deny", "git", "pull", sh("git pull --ff-only")],
    ["deny", "git", "checkout", sh("git checkout -b x")],
    ["deny", "git", "a branch made, or removed", sh("git branch x")],
    ["deny", "git", "a worktree made", sh("git worktree add ../x")],
    ["deny", "git", "stash", sh("git stash list")],
    ["deny", "git", "config", sh("git config user.name x")],
    ["deny", "git", "behind xargs", sh("echo x | xargs git add")],
    ["deny", "git", "in a package script", sh("pnpm exec git commit -m x")],
    ["deny", "git", "from code", sh(`node -e 'require("child_process").execSync("git commit -am x")'`)],
    ["pass", "git", "a read from code", sh(`node -e 'console.log(require("child_process").execFileSync("git", ["log", "-1"]).toString())'`)],
    ["deny", "file", "a diff into a file of the repo", sh("git diff --output=docs/x.diff HEAD~1")],
    ["pass", "git", "text that names a git write", sh(`grep -rn "git commit" docs/cc; echo "git push"`)],

    // ── query: no prod at all ──
    ["deny", "query", "a timed prod read", sh(`node scripts/db-query.mjs --prod --timeout 10s "select 1"`)],
    ["deny", "query", "the same, after a local one", sh(`node scripts/db-query.mjs --local "select 1" && node scripts/db-query.mjs --prod --timeout 30s "select 1"`)],
    ["deny", "query", "another script at prod", sh("node scripts/pgss-tick-sampler.mjs --prod --ticks 1")],
    ["deny", "query", "session:held", sh("pnpm session:held")],
    ["deny", "query", "session-held.mjs by path", sh("node scripts/session-held.mjs")],
    ["deny", "query", "from code", sh(`node -e 'require("child_process").execSync("node scripts/db-query.mjs --prod --timeout 5s x")'`)],
    ["pass", "query", "the local clone", sh(`node scripts/db-query.mjs --local "SELECT count(*) FROM votes WHERE chamber > 'A'"`)],

    // ── gh ──
    ["deny", "gh", "tests.yml", sh("gh workflow run tests.yml --ref feature/x")],
    ["deny", "gh", "tests.yml, after a read", sh("gh run list -L 1; gh workflow run tests.yml")],
    ["pass", "gh", "CI read", sh("gh run list --workflow tests.yml --branch main -L 20 --json headSha,status,conclusion,databaseId")],

    // ── stub ──
    ["pass", "stub", "the package script", sh("pnpm cc:stub fix FIX-1559 --desk ops")],
    ["pass", "stub", "by path, with nothing to do", sh("node scripts/cc-stub.mjs")],
    ["pass", "stub", "with this review's folder in front", sh(`CIVITICS_CC_PROMPTS_DIR="${F}" pnpm cc:stub fix FIX-1559`)],
    ["deny", "file", "with another folder in front", sh(`CIVITICS_CC_PROMPTS_DIR="${R}/docs" pnpm cc:stub fix FIX-1559`)],
    ["deny", "file", "a number claimed in another folder", sh(`CIVITICS_CC_PROMPTS_DIR=${R}/docs node scripts/cc-prompt.mjs --claim`)],

    // ── what a review's own commands are (docs/cc/REVIEW.md) ──
    ["pass", "contract", "verify, the open count, a count in the tree, the time", sh("pnpm cc:verify 540\npnpm fixes:status\nls docs/cc/reports | grep -c '\\.md$'\ndate -u +%Y-%m-%dT%H:%M:%SZ\npnpm cc:runner status")],
    ["pass", "contract", "the configured folder", sh(`node -e "import('./scripts/lib/cc-config.mjs').then(m=>console.log(m.loadCcConfig().promptsDir))"`)],
  ];
}
